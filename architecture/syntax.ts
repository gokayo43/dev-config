/**
 * A source file as its syntax tree, walked with the names each place sees: the
 * one door to the parser, and the scopes that tell an imported name from a
 * parameter that happens to share it.
 */
import { must } from "../narrowing.ts";
import type {
  ArrowFunctionExpression,
  Expression,
  Function as FunctionNode,
  Node,
  ParserOptions,
  ParseResult,
  Program,
  TSType,
} from "oxc-parser";

/** What the check takes of `oxc-parser`, an optional peer that each consumer installs itself. */
export interface Parser {
  readonly parse: (file: string, text: string) => Program | undefined;
  readonly childrenOf: (node: Node) => Node[];
}

/** Why the check could not judge at all, as against what it refused. */
export class Unable extends Error {}

interface Oxc {
  readonly parseSync: (file: string, text: string, options: ParserOptions) => ParseResult;
  readonly visitorKeys: Readonly<Record<string, readonly string[]>>;
}

/** The parser the repository installed, or `Unable` with the line that installs it. */
export async function loadParser(
  load: () => Promise<Oxc> = async () => await import("oxc-parser"),
): Promise<Parser> {
  let oxc: Oxc;
  try {
    oxc = await load();
  } catch (error) {
    throw new Unable(
      "this check reads source with oxc-parser, which could not be loaded here: install it with `bun add -d oxc-parser` or `npm install -D oxc-parser`",
      { cause: error },
    );
  }
  const { parseSync, visitorKeys } = oxc;
  return {
    parse: (file, text) => {
      const parsed = parseSync(file, text, { preserveParens: false });
      return parsed.errors.length > 0 ? undefined : parsed.program;
    },
    childrenOf: (node) => {
      const children: Node[] = [];
      for (const key of must(visitorKeys[node.type])) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- the parser's own table of keys says which fields of a node hold nodes, and no type of the union can be indexed by it
        const value = (node as unknown as Record<string, Node | (Node | null)[] | null>)[key];
        if (value === null || value === undefined) continue;
        if (!Array.isArray(value)) children.push(value);
        else for (const each of value) if (each !== null) children.push(each);
      }
      return children;
    },
  };
}

/** A name a file binds, and what the walk can say of its value. */
export interface Binding {
  readonly name: string;
  readonly scope: Scope;
  readonly kind: "import" | "const" | "variable" | "parameter" | "function" | "class" | "other";
  /** An import's module, and the name it takes of it: `*` for the whole, `default` for the default. */
  readonly from?: { readonly specifier: string; readonly name: string };
  /** The value a `const` was given, or the default of a parameter. */
  readonly value?: Expression | undefined;
  /** The names a destructuring took to reach this one from `value`; `undefined` for a shape no name reaches. */
  readonly path?: readonly string[] | undefined;
  /** Whether this is what a pattern left of `value`, under the names it did not take. */
  readonly isRest?: true;
  readonly type?: TSType | undefined;
  /** The annotation of the pattern this name was taken out of, by `path`. */
  readonly within?: TSType | undefined;
  /** The function a name declares, or the class it names or `this` is of. */
  readonly node?: FunctionNode | Class;
  /** What is done to the name or its value after it is declared, as the walk over the file met it. */
  readonly changes: Change[];
}

/** What happens to a name after its declaration, in the scope it happens in. */
type Change =
  | {
      /** `set` is `x = …`, `lay` puts keys over those there were, `add` puts a value behind them, as `+=` and `push` do. */
      readonly does: "set" | "lay" | "add";
      readonly scope: Scope;
      readonly node: Node;
    }
  /** It is an argument of a call, whose function may change it. */
  | {
      readonly does: "give";
      readonly scope: Scope;
      readonly call: Call;
      readonly argument: number;
    };

export type Class = Extract<Node, { type: "ClassDeclaration" | "ClassExpression" }>;
export type Call = Extract<Node, { type: "CallExpression" | "NewExpression" }>;

export const isClass = (node: Node): node is Class =>
  node.type === "ClassDeclaration" || node.type === "ClassExpression";

export class Scope {
  readonly names = new Map<string, Binding>();
  readonly parent: Scope | undefined;
  /** What `this` is in a method written directly here: the object or the class that holds it. */
  self: Binding | undefined;
  constructor(parent?: Scope) {
    this.parent = parent;
  }
  find(name: string): Binding | undefined {
    return this.names.get(name) ?? this.parent?.find(name);
  }
  bind(binding: Omit<Binding, "scope" | "changes">): void {
    // A name declared twice in one scope, as an overload is, holds no one value.
    this.names.set(
      binding.name,
      this.names.has(binding.name) && binding.kind !== "function"
        ? { name: binding.name, kind: "other", scope: this, changes: [] }
        : { ...binding, scope: this, changes: [] },
    );
  }
}

type Pattern = Extract<
  Node,
  { type: "ObjectPattern" | "ArrayPattern" | "AssignmentPattern" | "RestElement" }
>;

const PATTERNS: ReadonlySet<string> = new Set<Pattern["type"]>([
  "ObjectPattern",
  "ArrayPattern",
  "AssignmentPattern",
  "RestElement",
]);

const isPattern = (node: Node): node is Pattern => PATTERNS.has(node.type);

interface Declared {
  readonly kind: Binding["kind"];
  readonly value?: Expression | undefined;
  readonly path: readonly string[] | undefined;
  readonly within?: TSType | undefined;
  readonly isRest?: true;
}

function annotated(node: Node): TSType | undefined {
  return "typeAnnotation" in node &&
    node.typeAnnotation !== null &&
    node.typeAnnotation.type === "TSTypeAnnotation"
    ? node.typeAnnotation.typeAnnotation
    : undefined;
}

function bindPattern(scope: Scope, node: Node, declared: Declared): void {
  if (node.type === "Identifier") {
    scope.bind({ name: node.name, type: annotated(node), ...declared });
    return;
  }
  if (node.type === "TSParameterProperty") {
    bindPattern(scope, node.parameter, declared);
    return;
  }
  if (!isPattern(node)) return;
  const lost: Declared = { kind: declared.kind, path: undefined };
  const type = annotated(node);
  const within = type === undefined ? declared : { ...declared, within: type };
  switch (node.type) {
    case "ObjectPattern":
      for (const property of node.properties) {
        if (property.type === "RestElement") {
          const isWhole = declared.path?.length === 0;
          bindPattern(
            scope,
            property.argument,
            isWhole ? { ...within, path: undefined, isRest: true } : lost,
          );
          continue;
        }
        const key = keyOf(property.key, property.computed);
        bindPattern(
          scope,
          property.value,
          key === undefined || declared.path === undefined
            ? lost
            : { ...within, path: [...declared.path, key] },
        );
      }
      return;
    case "ArrayPattern":
      for (const element of node.elements) if (element !== null) bindPattern(scope, element, lost);
      return;
    case "AssignmentPattern":
      // A default stands in where nothing is given, so the name's value is one of two.
      bindPattern(
        scope,
        node.left,
        declared.kind === "parameter" ? { ...declared, value: node.right } : lost,
      );
      return;
    case "RestElement":
      bindPattern(scope, node.argument, lost);
  }
}

/** The name a property, a member or a key spells, where it spells one; a private one's begins with `#`. */
export function keyOf(key: Node, computed: boolean): string | undefined {
  if (key.type === "PrivateIdentifier") return `#${key.name}`;
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  if (key.type === "TemplateLiteral" && key.expressions.length === 0) {
    return key.quasis[0]?.value.cooked ?? undefined;
  }
  return !computed && key.type === "Identifier" ? key.name : undefined;
}

/** What the statements of one block bind, before any of them is walked: a name is seen above the line that declares it. */
function declare(scope: Scope, statements: readonly Node[]): void {
  for (const written of statements) {
    const statement =
      (written.type === "ExportNamedDeclaration" || written.type === "ExportDefaultDeclaration") &&
      written.declaration !== null
        ? written.declaration
        : written;
    switch (statement.type) {
      case "ImportDeclaration":
        for (const taken of statement.specifiers) {
          scope.bind({
            name: taken.local.name,
            kind: "import",
            from: { specifier: statement.source.value, name: takenName(taken) },
          });
        }
        break;
      case "VariableDeclaration":
        for (const { id, init } of statement.declarations) {
          bindPattern(scope, id, {
            kind: statement.kind === "const" ? "const" : "variable",
            value: init ?? undefined,
            path: [],
          });
        }
        break;
      case "FunctionDeclaration":
        if (statement.id !== null) {
          scope.bind({ name: statement.id.name, kind: "function", node: statement });
        }
        break;
      case "TSImportEqualsDeclaration":
        scope.bind(
          statement.moduleReference.type === "TSExternalModuleReference"
            ? {
                name: statement.id.name,
                kind: "import",
                from: { specifier: statement.moduleReference.expression.value, name: "*" },
              }
            : { name: statement.id.name, kind: "other" },
        );
        break;
      case "ClassDeclaration":
        if (statement.id !== null) {
          scope.bind({ name: statement.id.name, kind: "class", node: statement });
        }
        break;
      case "TSEnumDeclaration":
        scope.bind({ name: statement.id.name, kind: "other" });
        break;
      case "TSModuleDeclaration":
        if (statement.id.type === "Identifier")
          scope.bind({ name: statement.id.name, kind: "other" });
        break;
      default:
    }
  }
}

type Taken = Extract<Node, { type: "ImportDeclaration" }>["specifiers"][number];

/** The name an import takes of a module: `*` for the whole of it. */
export function takenName(taken: Taken): string {
  if (taken.type === "ImportNamespaceSpecifier") return "*";
  return taken.type === "ImportDefaultSpecifier" ? "default" : exportName(taken.imported);
}

export function exportName(name: Extract<Node, { type: "ImportSpecifier" }>["imported"]): string {
  return name.type === "Literal" ? name.value : name.name;
}

/** The TypeScript nodes that hold a value; every other one is a type, which the compiler erases. */
const TYPESCRIPT_VALUES: ReadonlySet<string> = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  "TSEnumDeclaration",
  "TSEnumBody",
  "TSEnumMember",
  "TSModuleDeclaration",
  "TSModuleBlock",
  "TSExportAssignment",
  "TSImportEqualsDeclaration",
  "TSExternalModuleReference",
  "TSParameterProperty",
]);

export const isType = (node: Node): boolean =>
  node.type.startsWith("TS") && !TYPESCRIPT_VALUES.has(node.type);

/** A function of any form whose body the file holds. */
export type AnyFunction = ArrowFunctionExpression | FunctionNode;

export const isFunction = (node: Node): node is AnyFunction =>
  node.type === "ArrowFunctionExpression" ||
  node.type === "FunctionExpression" ||
  node.type === "FunctionDeclaration";

/** What stands in an expression that hands on the value inside it as it is; nothing in any other. */
export function unwrapped(node: Node): Node | undefined {
  switch (node.type) {
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSNonNullExpression":
    case "TSTypeAssertion":
    case "TSInstantiationExpression":
    case "ChainExpression":
      return node.expression;
    case "AwaitExpression":
      return node.argument;
    default:
      return undefined;
  }
}

/** The expression inside all that hands it on. */
export function bare(node: Node): Node {
  let at = node;
  for (let inner = unwrapped(at); inner !== undefined; inner = unwrapped(at)) at = inner;
  return at;
}

/** The scope the statements of a file see. */
export function topScope(program: Program): Scope {
  const scope = new Scope();
  declare(scope, program.body);
  if (program.body.some(holdsVar)) for (const each of program.body) hoist(scope, each);
  return scope;
}

const holdsVar = (statement: Node): boolean =>
  statement.type !== "VariableDeclaration" && statement.type !== "FunctionDeclaration";

/** Binds the `var`s of nested blocks where the function that holds them sees them. */
function hoist(scope: Scope, statement: Node): void {
  switch (statement.type) {
    case "BlockStatement":
      for (const each of statement.body) hoistInto(scope, each);
      return;
    case "IfStatement":
      hoistInto(scope, statement.consequent);
      if (statement.alternate !== null) hoistInto(scope, statement.alternate);
      return;
    case "ForStatement":
      if (statement.init !== null) hoistInto(scope, statement.init);
      hoistInto(scope, statement.body);
      return;
    case "ForInStatement":
    case "ForOfStatement":
      hoistInto(scope, statement.left);
      hoistInto(scope, statement.body);
      return;
    case "WhileStatement":
    case "DoWhileStatement":
      hoistInto(scope, statement.body);
      return;
    case "TryStatement":
      hoistInto(scope, statement.block);
      if (statement.handler !== null) hoistInto(scope, statement.handler.body);
      if (statement.finalizer !== null) hoistInto(scope, statement.finalizer);
      return;
    default:
  }
}

function hoistInto(scope: Scope, statement: Node): void {
  if (statement.type === "VariableDeclaration") {
    if (statement.kind === "var") declare(scope, [statement]);
    return;
  }
  hoist(scope, statement);
}

/** The nodes that may open a scope; asked first, since every node a walk meets is asked. */
const OPENS: ReadonlySet<string> = new Set<Node["type"]>([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ObjectExpression",
  "ClassDeclaration",
  "ClassExpression",
  "BlockStatement",
  "StaticBlock",
  "TSModuleBlock",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "CatchClause",
  "SwitchStatement",
]);
const OPENED = new WeakMap<Node, Scope>();

/**
 * The scope `node` opens over its children, where it opens one. One node opens
 * one scope, so that a name is the same binding to whoever comes by it.
 */
export function scopeWithin(node: Node, outer: Scope): Scope {
  if (!OPENS.has(node.type)) return outer;
  const known = OPENED.get(node);
  if (known !== undefined) return known;
  const scope = opened(node, outer);
  if (scope !== outer) OPENED.set(node, scope);
  return scope;
}

function opened(node: Node, outer: Scope): Scope {
  switch (node.type) {
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression": {
      const scope = new Scope(outer);
      if (node.type === "FunctionExpression" && node.id !== null) {
        scope.bind({ name: node.id.name, kind: "function", node });
      }
      for (const param of node.params) bindPattern(scope, param, { kind: "parameter", path: [] });
      if (node.type !== "ArrowFunctionExpression" && !scope.names.has("this")) {
        scope.names.set("this", outer.self ?? { name: "this", kind: "other", scope, changes: [] });
      }
      if (node.body?.type === "BlockStatement") {
        const body = new Scope(scope);
        declare(body, node.body.body);
        for (const each of node.body.body) hoist(body, each);
        return body;
      }
      return scope;
    }
    case "ObjectExpression": {
      const hasMethod = node.properties.some(
        (each) => each.type === "Property" && each.value.type === "FunctionExpression",
      );
      if (!hasMethod) return outer;
      const scope = new Scope(outer);
      scope.self = {
        name: "this",
        kind: "const",
        scope: outer,
        value: node,
        path: [],
        changes: [],
      };
      return scope;
    }
    case "ClassDeclaration":
    case "ClassExpression": {
      const scope = new Scope(outer);
      scope.self = { name: "this", kind: "class", scope, node, changes: [] };
      scope.names.set("this", scope.self);
      return scope;
    }
    case "BlockStatement":
    case "StaticBlock":
    case "TSModuleBlock": {
      if (!node.body.some(declares)) return outer;
      const scope = new Scope(outer);
      declare(scope, node.body);
      return scope;
    }
    case "ForStatement":
    case "ForInStatement":
    case "ForOfStatement": {
      const head = node.type === "ForStatement" ? node.init : node.left;
      if (head?.type !== "VariableDeclaration") return outer;
      const scope = new Scope(outer);
      if (node.type === "ForStatement") {
        declare(scope, [head]);
        return scope;
      }
      // The loop gives the name its values, so none of them is the name's own.
      for (const { id } of head.declarations) {
        bindPattern(scope, id, { kind: "variable", path: undefined });
      }
      return scope;
    }
    case "CatchClause": {
      if (node.param === null) return outer;
      const scope = new Scope(outer);
      bindPattern(scope, node.param, { kind: "variable", path: undefined });
      return scope;
    }
    case "SwitchStatement": {
      const scope = new Scope(outer);
      for (const each of node.cases) declare(scope, each.consequent);
      return scope;
    }
    default:
      return outer;
  }
}

const declares = (statement: Node): boolean =>
  statement.type.endsWith("Declaration") && statement.type !== "TSTypeAliasDeclaration";

/** One node as a walk meets it: the scope it stands in, and what stands around it, the nearest last. */
export type Visit = (node: Node, scope: Scope, around: readonly Node[]) => void;

/** The nodes that hold no other: half of a file's are such or a plain name, so asking spares half of the walk. */
const LEAVES: ReadonlySet<string> = new Set<Node["type"]>([
  "Literal",
  "JSXIdentifier",
  "JSXText",
  "TemplateElement",
]);

const isLeaf = (node: Node): boolean =>
  node.type === "Identifier"
    ? !("typeAnnotation" in node && node.typeAnnotation !== null)
    : LEAVES.has(node.type);

/**
 * Visits every node that holds a value, outermost first. A type is visited
 * itself and not walked into: what it names is erased.
 */
export function walk(parser: Parser, program: Program, top: Scope, visit: Visit): void {
  const around: Node[] = [];
  const at = (node: Node, scope: Scope): void => {
    visit(node, scope, around);
    if (isLeaf(node) || isType(node)) return;
    const inner = scopeWithin(node, scope);
    around.push(node);
    for (const child of parser.childrenOf(node)) at(child, inner);
    around.pop();
  };
  for (const statement of program.body) at(statement, top);
}

/** Whether an identifier stands for a value the program reads, rather than for a name it gives. */
export function isRead(node: Node, parent: Node | undefined): boolean {
  switch (parent?.type) {
    case "MemberExpression":
      return parent.object === node || parent.computed;
    case "Property":
      // In a pattern the value is the name that is bound, and a shorthand's key is its value.
      return parent.value === node || parent.computed;
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
    case "MetaProperty":
    case "ExportAllDeclaration":
      return false;
    case "MethodDefinition":
    case "PropertyDefinition":
    case "AccessorProperty":
      return parent.key !== node || parent.computed;
    case "TSEnumMember":
      return parent.id !== node;
    default:
      return true;
  }
}

/** The name a value is written with: its last part, and for an import the name its module gave it. */
export function calledName(written: Node, scope: Scope): string | undefined {
  const node = bare(written);
  if (node.type === "MemberExpression") return keyOf(node.property, node.computed);
  if (node.type !== "Identifier") return undefined;
  const from = scope.find(node.name)?.from;
  return from === undefined || from.name === "*" || from.name === "default" ? node.name : from.name;
}

/** Where each line of the last text asked about ends. A file is asked about at each of its calls, one file after another. */
let lastAsked: { readonly text: string; readonly ends: readonly number[] } | undefined;

function lineEnds(text: string): readonly number[] {
  if (lastAsked?.text === text) return lastAsked.ends;
  const ends: number[] = [];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) ends.push(at);
  lastAsked = { text, ends };
  return ends;
}

/** The line of an offset, from 1. */
export function lineAt(text: string, offset: number): number {
  const ends = lineEnds(text);
  let before = 0;
  let above = ends.length;
  while (before < above) {
    const middle = (before + above) >> 1;
    if (must(ends[middle]) < offset) before = middle + 1;
    else above = middle;
  }
  return before + 1;
}

const LONGEST = 100;

/**
 * An expression as a finding quotes it: from its tree and not its text, so a
 * change of quotes, breaks or spacing never changes a line of the exceptions.
 */
export function said(node: Node): string {
  const whole = spelled(node, 0).replaceAll(/\s+/g, " ").trim();
  return whole.length > LONGEST ? `${whole.slice(0, LONGEST - 1)}…` : whole;
}

const DEEPEST = 4;

function spelled(node: Node, depth: number): string {
  const inner = (each: Node): string => (depth >= DEEPEST ? "…" : spelled(each, depth + 1));
  switch (node.type) {
    case "Identifier":
      return node.name;
    case "ThisExpression":
      return "this";
    case "Literal":
      return typeof node.value === "string" ? JSON.stringify(node.value) : String(node.value);
    case "MemberExpression":
      return node.computed
        ? `${inner(node.object)}[${inner(node.property)}]`
        : `${inner(node.object)}.${keyOf(node.property, false)}`;
    case "CallExpression":
    case "NewExpression":
      return `${node.type === "NewExpression" ? "new " : ""}${inner(node.callee)}(${node.arguments.map(inner).join(", ")})`;
    case "ImportExpression":
      return `import(${inner(node.source)})`;
    case "SpreadElement":
      return `...${inner(node.argument)}`;
    case "ObjectExpression":
      return node.properties.length === 0
        ? "{}"
        : `{ ${node.properties
            .map((each) =>
              each.type === "SpreadElement"
                ? inner(each)
                : `${keyOf(each.key, each.computed) ?? "[…]"}: ${inner(each.value)}`,
            )
            .join(", ")} }`;
    case "ArrayExpression":
      return `[${node.elements.map((each) => (each === null ? "" : inner(each))).join(", ")}]`;
    case "TemplateLiteral":
      return `\`${node.quasis
        .map((quasi, at) => {
          const hole = node.expressions[at];
          return quasi.value.raw + (hole === undefined ? "" : `\${${inner(hole)}}`);
        })
        .join("")}\``;
    case "TaggedTemplateExpression":
      return `${inner(node.tag)}${inner(node.quasi)}`;
    case "ConditionalExpression":
      return `${inner(node.test)} ? ${inner(node.consequent)} : ${inner(node.alternate)}`;
    case "LogicalExpression":
    case "BinaryExpression":
      return `${inner(node.left)} ${node.operator} ${inner(node.right)}`;
    case "ArrowFunctionExpression":
    case "FunctionExpression":
      return "() => …";
    default: {
      const held = bare(node);
      return held === node ? `<${node.type}>` : spelled(held, depth);
    }
  }
}
