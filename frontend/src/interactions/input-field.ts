// Only controls whose values the reader can safely edit as plain strings.
export const INPUT_TYPES = ["text", "search", "number", "range", "date", "time", "email", "tel", "url", "textarea"] as const;
export type InputType = typeof INPUT_TYPES[number];
export interface InputField {
  type: InputType;
  min?: string;
  max?: string;
  step?: string;
  required?: boolean;
}
export function isInputField(value: unknown): value is InputField {
  const field = value as Partial<InputField> | null;
  return !!field && INPUT_TYPES.some(type => field.type === type)
    && [field.min, field.max, field.step].every(v => v === undefined || typeof v === "string" && v.length <= 64)
    && (field.required === undefined || typeof field.required === "boolean");
}
