// The SugarCube key is also the on-disk identifier for existing books and saves.
export const TWINE_FORMATS = {
  SugarCube: "sugarcube-2-runtime",
  Harlowe: "harlowe-runtime",
  Chapbook: "chapbook-runtime",
  Snowman: "snowman-runtime",
  Sugarcane: "sugarcane-runtime",
  Jonah: "jonah-runtime",
} as const;

export type TwineEngine = keyof typeof TWINE_FORMATS;
export type TwineFormat = typeof TWINE_FORMATS[TwineEngine];
export const TWINE_ENGINES = Object.keys(TWINE_FORMATS) as TwineEngine[];

export function engineForFormat(format: string | null | undefined): TwineEngine | undefined {
  return TWINE_ENGINES.find(engine => TWINE_FORMATS[engine] === format);
}

export function isHtmlFile(file: { extension: string; mimeType?: string }): boolean {
  return /^html?$/i.test(file.extension) || file.mimeType?.split(";", 1)[0].trim().toLowerCase() === "text/html";
}

export function isTwineZip(file: { extension: string; mimeType?: string }): boolean {
  const type = file.mimeType?.split(";", 1)[0].trim().toLowerCase();
  if (type === "text/html") return false;
  return file.extension.toLowerCase() === "zip" || type === "application/zip" || type === "application/x-zip-compressed";
}
