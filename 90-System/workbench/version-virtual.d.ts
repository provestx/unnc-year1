declare module "virtual:workbench-version" {
  const version: string;
  export const appCommit: string | null;
  export default version;
}
