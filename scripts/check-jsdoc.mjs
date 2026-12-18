/** @file Check maintained APIs and named helpers for JSDoc using the same TypeScript parser as the build. */

import { readdirSync } from "node:fs";
import ts from "typescript";

const files = ["src", "native-ui", "scripts", "tests", "server/src", "server/tests"].flatMap((dir) =>
  readdirSync(dir, { recursive: true })
    .filter((path) => /\.[mc]?[jt]sx?$/.test(path))
    .map((path) => dir + "/" + path.replaceAll("\\", "/")),
);
files.push(...readdirSync(".").filter((file) => file.endsWith(".config.ts")));
const program = ts.createProgram(files, {
  allowJs: true,
  skipLibCheck: true,
  noEmit: true,
  strict: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
});
const checker = program.getTypeChecker();
const failures = [];
let functions = 0,
  declarations = 0;

/**
 * Match named declarations without treating an inline event handler as a separate public API.
 *
 * @param {ts.Node} node - Current syntax tree node.
 * @returns Named function declaration and its documentation owner, or undefined for other nodes.
 */
function callable(node) {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  )
    return { owner: node, fn: node };
  if (!ts.isVariableDeclaration(node) || !node.initializer) return;
  if (ts.isFunctionExpression(node.initializer) || ts.isArrowFunction(node.initializer))
    return { owner: node.parent.parent, fn: node.initializer };
}

/**
 * Determine whether a result carries a value useful to the caller.
 *
 * @param {ts.SignatureDeclaration} fn - Function, method or accessor to inspect.
 * @returns {boolean} Whether the declaration needs a return description.
 */
function hasResult(fn) {
  if (ts.isConstructorDeclaration(fn)) return false;
  const signature = checker.getSignatureFromDeclaration(fn);
  if (!signature) return false;
  const type = checker.getReturnTypeOfSignature(signature);
  return !["void", "Promise<void>", "never"].includes(checker.typeToString(type));
}

/**
 * Compare parameter tags to the declared parameter order, allowing names for destructured values.
 *
 * @param {ts.SignatureDeclaration} fn - Callable with its real parameter names.
 * @param {ts.JSDoc} doc - Attached documentation block.
 * @returns {string[]} Missing, out-of-order or incomplete tag descriptions.
 */
function checkTags(fn, doc) {
  const tags = doc.tags ?? [];
  const params = tags.filter(ts.isJSDocParameterTag);
  const errors = [];
  if (params.length !== fn.parameters.length) errors.push("parameter count");
  fn.parameters.forEach((parameter, i) => {
    const tag = params[i];
    if (!tag?.comment || (ts.isIdentifier(parameter.name) && parameter.name.text !== tag.name.getText()))
      errors.push("describe " + parameter.name.getText());
  });
  if (hasResult(fn) && !tags.some((t) => ts.isJSDocReturnTag(t) && t.comment))
    errors.push("describe return value");
  return errors;
}

/**
 * Locate declaration types that need a summary even when they have no callable signature.
 *
 * @param {ts.Node} node - Declaration or expression from a maintained source file.
 * @returns {boolean} Whether the declaration is a type, class or exported variable.
 */
function needsSummary(node) {
  if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node))
    return true;
  if (
    !ts.isVariableStatement(node) ||
    !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  )
    return false;
  return !node.declarationList.declarations.some(callable);
}

/**
 * Report coverage problems with source locations so a contributor can fix them directly.
 *
 * @param {ts.Node} node - Current node in the file traversal.
 */
function inspect(node) {
  const match = callable(node);
  if (match || needsSummary(node)) {
    if (match) functions++;
    else declarations++;
    const owner = match?.owner ?? node;
    const doc = ts.getJSDocCommentsAndTags(owner).filter(ts.isJSDoc).at(-1);
    const problems = !doc?.comment ? ["missing summary"] : match ? checkTags(match.fn, doc) : [];
    if (problems.length) {
      const file = node.getSourceFile();
      const position = file.getLineAndCharacterOfPosition(node.getStart());
      failures.push(file.fileName + ":" + (position.line + 1) + " " + problems.join(", "));
    }
  }
  ts.forEachChild(node, inspect);
}

for (const file of files) {
  const source = program.getSourceFile(file);
  if (!source?.text.startsWith("/**") || !source.text.split("*/", 1)[0].includes("@file"))
    failures.push(file + " missing file summary");
  if (source) inspect(source);
}
for (const issue of failures) console.error(issue);
if (failures.length) process.exitCode = 1;
console.log(
  "Checked JSDoc in " +
    files.length +
    " files, " +
    functions +
    " named functions and " +
    declarations +
    " other declarations.",
);
