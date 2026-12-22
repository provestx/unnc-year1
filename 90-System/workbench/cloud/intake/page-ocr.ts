export type PageOcrAssets = ReadonlyMap<string, Uint8Array>;

// Executed in the isolated PDF browser. Keep this function self-contained.
// Engine and language data are supplied only by the verified route handler.
export async function initPageOcr(sizes: Record<string, number>) {
  type Api = {
    Init(path: string, languages: string, mode: number): number;
    SetPageSegMode(mode: number): void;
    SetImage(
      ptr: number,
      w: number,
      h: number,
      channels: number,
      stride: number,
    ): void;
    Recognize(monitor: number): number;
    GetUTF8Text(): string;
    Clear(): void;
  };
  const scope = globalThis as unknown as {
    TesseractCore(options: { wasmBinary: ArrayBuffer }): Promise<{
      FS: { writeFile(path: string, data: Uint8Array): void };
      TessBaseAPI: new () => Api;
      HEAPU8: Uint8Array;
      _malloc(bytes: number): number;
      _free(ptr: number): void;
    }>;
    readScan(canvas: HTMLCanvasElement): string;
  };
  const load = async (path: string) => {
    const size = sizes[path];
    if (!Number.isSafeInteger(size) || size < 1 || size > 4 * 1024 * 1024) throw Error();
    const data = new Uint8Array(size);
    const length = 512 * 1024;
    for (let start = 0; start < size; start += length) {
      const res = await fetch(path + "?part=" + start / length);
      if (!res.ok) throw Error();
      const part = new Uint8Array(await res.arrayBuffer());
      if (part.length !== Math.min(length, size - start)) throw Error();
      data.set(part, start);
    }
    if (path === "/core.bin") return data.buffer;
    return new Response(
      new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip")),
    ).arrayBuffer();
  };
  const [wasmBinary, chi, eng] = await Promise.all([
    load("/core.bin"),
    load("/chi.bin"),
    load("/eng.bin"),
  ]);
  const core = await scope.TesseractCore({ wasmBinary });
  core.FS.writeFile("/chi_sim.traineddata", new Uint8Array(chi));
  core.FS.writeFile("/eng.traineddata", new Uint8Array(eng));
  const api = new core.TessBaseAPI();
  if (api.Init("/", "chi_sim+eng", 1) !== 0) throw Error();
  api.SetPageSegMode(11);
  scope.readScan = (canvas) => {
    const { width, height } = canvas;
    const pixels = canvas
      .getContext("2d")!
      .getImageData(0, 0, width, height).data;
    const ptr = core._malloc(width * height);
    if (!ptr) throw Error();
    try {
      for (let i = 0; i < pixels.length; i += 4)
        core.HEAPU8[ptr + (i >> 2)] =
          (77 * pixels[i] + 150 * pixels[i + 1] + 29 * pixels[i + 2]) >> 8;
      api.SetImage(ptr, width, height, 1, width);
      if (api.Recognize(0) !== 0) throw Error();
      const text = api.GetUTF8Text();
      if (typeof text !== "string" || text.length > 32000) throw Error();
      return text.trim();
    } finally {
      api.Clear();
      core._free(ptr);
    }
  };
}
