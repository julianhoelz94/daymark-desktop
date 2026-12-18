/** @file Detect direct dependencies that cross the controller, domain or renderer boundary. */

import { globSync, readFileSync } from "node:fs";
import ts from "typescript";

const sql =
  /^\s*(?:SELECT\b|WITH\s+(?:RECURSIVE\s+)?\w+\s+AS\s*\(|(?:INSERT|REPLACE)\s+INTO|DELETE\s+FROM|UPDATE\s+\S+\s+SET|(?:CREATE|DROP|ALTER)\s+(?:TABLE|INDEX)|PRAGMA\b)/i;
const database = /(?:^|[/:])(?:sqlite3?|better-sqlite3|rusqlite|sqlx)(?:$|[/:])/i;
const ui = /(?:^|[/:])(?:ui|native-ui|react(?:-dom)?|vue|svelte|@tauri-apps|tauri)(?:$|[/:.])/;
const secrets =
  /(?:keytar|keyring|credentials?|stronghold|(?:^|node:)(?:fs|process)(?:$|\/)|plugin-store)/i;
const sensitive =
  /^(?:process\.env|navigator\.credentials|document\.cookie|localStorage|sessionStorage)$/;

/**
 * Identify the source's responsibilities from repository-relative directory and module names.
 * @param {string} file - Normalized path to a runtime source.
 * @returns Which dependency rules apply.
 */
function roles(file) {
  return {
    domain: file.startsWith("native-core/") || /^src\/(?:entities|services|domain)\//.test(file),
    controller: /\/(?:controllers?|commands?)(?:[./_])/.test(file),
    renderer: /^(?:native-ui|src\/ui)\//.test(file),
  };
}

/**
 * Check Rust use paths, qualified expressions and SQL literals. Skip documentation lines.
 * @param {string} source - Rust source.
 * @param {object} role - Applicable boundaries.
 * @returns {string | undefined} First forbidden dependency, if present.
 */
function rustDependency(source, role) {
  const code = source.replace(/^\s*\/\/.*$/gm, "");
  const framework =
    code.match(/\b(tauri|ui|native_ui)\s*::/)?.[1] ??
    code.match(/\buse\s+(?:\w+::)*(tauri|ui|native_ui)\s*(?:;|as\b)/)?.[1];
  if (role.domain && framework) return framework;
  if (!role.controller) return;
  const driver = code.match(/\b(rusqlite|sqlx)\s*::/)?.[1];
  if (driver) return driver;
  if ([...code.matchAll(/"([^"]*)"/g)].some((match) => sql.test(match[1]) || match[1].endsWith(".sql")))
    return "SQL";
}

/**
 * Check TypeScript import, export, require and dynamic import targets.
 * @param {string} source - Script source.
 * @param {object} role - Applicable boundaries.
 * @returns {string | undefined} First forbidden import.
 */
function forbiddenImport(source, role) {
  const modules = ts.preProcessFile(source, true, true).importedFiles;
  return modules.find(
    ({ fileName }) =>
      (role.controller && (database.test(fileName) || fileName.endsWith(".sql"))) ||
      (role.domain && ui.test(fileName)) ||
      (role.renderer && secrets.test(fileName)),
  )?.fileName;
}

/**
 * Inspect executable syntax without matching words in comments or user-facing labels.
 * @param {string} source - Script source.
 * @param {object} role - Applicable boundaries.
 * @returns {string | undefined} First forbidden expression.
 */
function scriptDependency(source, role) {
  const tree = ts.createSourceFile("input.ts", source, ts.ScriptTarget.Latest);
  /**
   * Match SQL strings and direct use of browser or process credential APIs.
   * @param {ts.Node} node - Current syntax node.
   * @returns {string | undefined} First forbidden expression in this subtree.
   */
  function inspect(node) {
    if (
      role.controller &&
      (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) &&
      sql.test(node.text)
    )
      return "SQL";
    if (
      role.renderer &&
      (ts.isIdentifier(node) ||
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node))
    ) {
      const expression = node
        .getText(tree)
        .replace(/\[['"](\w+)['"]\]/g, ".$1")
        .replace(/^(?:window|globalThis)\./, "")
        .replaceAll("?.", ".");
      if (sensitive.test(expression)) return expression;
    }
    return ts.forEachChild(node, inspect);
  }
  return forbiddenImport(source, role) ?? inspect(tree);
}

/**
 * Fail at the direct edge from the offending source to a forbidden API.
 * @param {string} file - Repository-relative source path.
 * @param {string} source - File contents.
 * @throws If a controller contains SQL, the domain imports a UI, or the renderer reads secrets.
 */
export function checkFile(file, source) {
  const role = roles(file);
  const dependency = file.endsWith(".rs")
    ? rustDependency(source, role)
    : scriptDependency(source, role);
  if (dependency) throw Error("Forbidden dependency: " + file + " -> " + dependency);
}

/** Scan renderer, domain and controller sources before compiling them. */
export function checkDependencies() {
  const sources = globSync([
    "{native-ui,src}/**/*.{ts,tsx,js,mjs}",
    "{native-core,src-tauri}/src/**/*.rs",
  ]);
  for (const file of sources) checkFile(file.replaceAll("\\", "/"), readFileSync(file, "utf8"));
  console.log("Dependency direction checked in " + sources.length + " files.");
}
