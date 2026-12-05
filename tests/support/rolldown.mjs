import { resolve } from "node:path";

import { rolldown } from "rolldown";

/** Bundle a fixture and always release Rolldown's resources. */
export async function bundleTest(input, output, write = true) {
  const bundle = await rolldown(input);
  try {
    return await (write ? bundle.write(output) : bundle.generate(output));
  } finally {
    await bundle.close();
  }
}

/** Resolve inline TypeScript imports from a real file location. */
export function virtualEntry(code, directory = process.cwd(), plugins = []) {
  const entry = resolve(directory, "__fixture__.ts");
  return {
    input: entry,
    plugins: [
      ...plugins,
      {
        name: "fixture-entry",
        load(id) {
          if (id === entry) {
            return {
              code,
              moduleType: "ts",
            };
          }
        },
        resolveId(source) {
          if (source === entry) {
            return entry;
          }
        },
      },
    ],
  };
}
