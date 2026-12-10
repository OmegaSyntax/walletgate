import chains from "../../../node/data/chains.json";
import vectors from "../../../node/data/vectors.json";

const files: Record<string, string> = {
  "chains.json": JSON.stringify(chains),
  "vectors.json": JSON.stringify(vectors),
};

const fileName = (path: string) => String(path).split(/[\\/]/).pop() ?? "";

export const existsSync = (path: string) => fileName(path) in files;

export function readFileSync(path: string): string {
  const text = files[fileName(path)];
  if (text === undefined) throw new Error(`no bundled file for ${path}`);
  return text;
}

export default { existsSync, readFileSync };
