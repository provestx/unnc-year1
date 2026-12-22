declare module "virtual:workbench-range-pdf-assets" {
  export const pageOcrManifest: readonly { route: string; fileName: string; digest: string; size: number }[];
  export function builtRangePdfAssets(): import("./intake/large-range-browser").LargeRangePdfEngineAssets;
}
