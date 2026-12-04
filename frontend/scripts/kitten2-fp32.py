"""Build an ONNX graph referencing KittenML's original English FP32 safetensors.

Usage: python kitten2-fp32.py upstream-int8.onnx weights.safetensors output.onnx
The input revisions are pinned in src/audio/kitten2-catalog.json. Only network
topology and fixed DSP constants come from the ONNX export. Every learned
initializer comes from the separate FP32 checkpoint downloaded at install time.
Requires the Python onnx package.
"""
import argparse
import json
from math import prod
from pathlib import Path

import onnx
from onnx import TensorProto, helper


def build(graph_file, weights_file, output):
    with weights_file.open("rb") as file:
        header_size = int.from_bytes(file.read(8), "little")
        weights = json.loads(file.read(header_size))
    model = onnx.load(graph_file)
    graph = model.graph
    original = list(graph.initializer)
    nodes = [n for n in graph.node if n.op_type != "DequantizeLinear"]
    prefix = []
    del graph.initializer[:]
    initialized = set()

    def external(name, key, shape=None, gate=None):
        tensor = weights[key]
        start, end = tensor["data_offsets"]
        shape = shape or tensor["shape"]
        length = prod(shape) * 4
        assert tensor["dtype"] == "F32"
        assert end - start == length * (4 if gate is not None else 1)
        if gate is not None:
            start += gate * length
        value = graph.initializer.add(name=name, data_type=TensorProto.FLOAT,
                                      dims=shape, data_location=TensorProto.EXTERNAL)
        for k, v in dict(location="weights.safetensors", offset=8 + header_size + start, length=length).items():
            value.external_data.add(key=k, value=str(v))
        initialized.add(name)

    def op(kind, inputs, out, **attrs):
        prefix.append(helper.make_node(kind, inputs, [out], **attrs))
        initialized.add(out)

    def parameter(name, key):
        if key in weights:
            external(name, key)
            return
        # PyTorch weight_norm, along output dimension 0.
        external(name + "_v", key + "_v")
        external(name + "_g", key + "_g")
        axes = list(range(1, len(weights[key + "_v"]["shape"])))
        op("ReduceL2", [name + "_v"], name + "_norm", axes=axes, keepdims=1)
        op("Div", [name + "_g", name + "_norm"], name + "_factor")
        op("Mul", [name + "_v", name + "_factor"], name)

    def lstm(name, layer, params):
        directions = []
        for direction in ("", "_reverse"):
            gates = []
            for param in params:
                key = f"{layer}.{param}_l0{direction}"
                dim, *tail = weights[key]["shape"]
                # PyTorch IFGO -> ONNX IOFC. Add the direction dimension.
                for gate in (0, 3, 1, 2):
                    part = f"{key}_gate{gate}"
                    external(part, key, [1, dim // 4, *tail], gate)
                    gates.append(part)
            out = name + (direction or "_forward")
            op("Concat", gates, out, axis=1)
            directions.append(out)
        op("Concat", directions, name, axis=0)

    for n in nodes:
        # ORT Web omits float64 kernels. The harmonic phase accumulator is
        # already cast back to float32 by the upstream graph after CumSum.
        if n.op_type == "Cast" and n.attribute[0].i == TensorProto.DOUBLE:
            n.attribute[0].i = TensorProto.FLOAT
        if n.op_type == "LSTM":
            layer = n.name.split("/")[1]
            key = {"lstm": "text_encoder.lstm", "lstm_1": "predictor.lstm",
                   "shared": "predictor.shared"}.get(layer, "predictor.text_encoder." + layer)
            for name, params in zip(n.input[1:4], [["weight_ih"], ["weight_hh"], ["bias_ih", "bias_hh"]]):
                lstm(name, key, params)
        elif n.op_type == "MatMul" and n.input[1].startswith("onnx::") and n.input[1] not in initialized:
            key = ".".join(n.name.strip("/").split("/")[:-1])
            key = {"l_linear": "decoder.generator.m_source.l_linear",
                   "duration_proj.linear_layer": "predictor.duration_proj.linear_layer"}.get(key, key)
            name = n.input[1]
            parameter(name + "_matrix", key + ".weight")
            op("Transpose", [name + "_matrix"], name, perm=[1, 0])
        elif n.op_type == "Gemm" and ".fc.weight" in n.input[1]:
            norm = n.input[1].removeprefix("m.").split(".fc.weight")[0] + ".norm."
        elif n.op_type in ("Mul", "Add") and n.input[1].startswith("onnx::"):
            key = norm + ("weight" if n.op_type == "Mul" else "bias")
            external(n.input[1], key, [1, *weights[key]["shape"], 1])

    for tensor in original:
        name = tensor.name
        if name in initialized or name.endswith(("_zp", "_scale")):
            continue
        if name.startswith("m."):
            key = name[2:].removesuffix("_q")
            target = name[:-2] + "_dq" if name.endswith("_q") else name
            parameter(target, key)
        elif name.endswith("_q") and name[:-2] + "_dq" in initialized:
            continue
        elif name == "harm" or name.startswith("stft."):
            graph.initializer.append(tensor)
        else:
            raise ValueError(f"Unmapped initializer {name}")
    del graph.node[:]
    graph.node.extend(prefix + nodes)
    output.write_bytes(model.SerializeToString())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("graph", "weights", "output"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    build(args.graph, args.weights, args.output)
