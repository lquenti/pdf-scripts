import { readFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import { fail } from "./error.ts";

export interface KeySegment {
  id: string;
  text: string;
  label: string;
  description: string;
}

const FIELDS = ["id", "text", "label", "description"] as const;

export async function loadKeyAnatomy(guideDir: string): Promise<KeySegment[]> {
  const file = path.join(guideDir, "src/components/KeyAnatomy.tsx");
  const source = await readFile(file, "utf8").catch(() => {
    fail(file, 1, "File not found");
  });

  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );

  const declaration = findSegments(sourceFile);
  if (!declaration) {
    fail(file, 1, "Cannot find the SEGMENTS array");
  }

  const initializer = unwrap(declaration.initializer);
  if (!initializer || !ts.isArrayLiteralExpression(initializer)) {
    fail(file, lineOf(sourceFile, declaration), "SEGMENTS must be an array literal");
  }

  return initializer.elements.map((node, index) => {
    const object = unwrap(node);
    if (!ts.isObjectLiteralExpression(object)) {
      fail(
        file,
        lineOf(sourceFile, node),
        `SEGMENTS[${index}] must be an object literal`,
      );
    }

    const segment = {} as KeySegment;
    for (const field of FIELDS) {
      segment[field] = readStringProperty(
        object,
        field,
        index,
        file,
        sourceFile,
      );
    }
    return segment;
  });
}

function findSegments(node: ts.Node): ts.VariableDeclaration | undefined {
  if (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.name.text === "SEGMENTS"
  ) {
    return node;
  }
  return ts.forEachChild(node, findSegments);
}

function unwrap(node: ts.Expression): ts.Expression;
function unwrap(node: ts.Expression | undefined): ts.Expression | undefined;
function unwrap(node: ts.Expression | undefined): ts.Expression | undefined {
  let current = node;
  while (
    current &&
    (ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isParenthesizedExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function readStringProperty(
  object: ts.ObjectLiteralExpression,
  field: string,
  index: number,
  file: string,
  sourceFile: ts.SourceFile,
): string {
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) {
      continue;
    }
    const name = propertyName(property.name);
    if (name !== field) {
      continue;
    }

    const value = unwrap(property.initializer);
    if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) {
      return value.text;
    }
    fail(
      file,
      lineOf(sourceFile, value),
      `SEGMENTS[${index}].${field} must be a string literal`,
    );
  }

  fail(
    file,
    lineOf(sourceFile, object),
    `SEGMENTS[${index}] is missing the "${field}" field`,
  );
}

function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function lineOf(sourceFile: ts.SourceFile, node: ts.Node): number {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return position.line + 1;
}
