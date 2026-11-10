import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Exemptions must stay tiny. Today-page calendar / right cards / greeting are
 * frozen this pass: list missing icons in the review report, do not restyle.
 */
export const CLICKABLE_ICON_EXEMPTIONS = [
  {
    file: "app/account/TodayCalendar.tsx",
    reason: "今天页大日历格子与面板按钮冻结外观/布局，本轮只列缺图标不改",
  },
  {
    file: "app/account/LearningCalendar.tsx",
    reason: "今天页大日历数据壳，控件都在 TodayCalendar，本轮不改外观",
  },
  {
    file: "app/today-greeting-title.tsx",
    reason: "今天页问候语冻结外观/布局",
  },
  {
    file: "app/account/AccountToday.tsx",
    reason: "今天页右侧任务卡片区域冻结外观/布局",
  },
  {
    file: "app/account/ContinueLearning.tsx",
    reason: "今天页右侧继续学习卡片冻结外观/布局",
  },
  {
    file: "app/account/UndatedTasksDock.tsx",
    reason: "今天页右侧未定期任务卡片冻结外观/布局",
  },
  {
    file: "app/account/TaskCompletion.tsx",
    reason: "嵌在今天页日历任务行里的完成控件，本轮不改外观",
  },
  {
    file: "app/account/ReviewLoadSettings.tsx",
    reason: "嵌在今天页日历复习侧栏，本轮不改外观",
  },
  {
    file: "app/learning/DueReviewSummary.tsx",
    reason: "嵌在今天页日历复习卡片，本轮不改外观",
  },
  {
    file: "components/action-control.tsx",
    reason: "通用按钮包装，图标由调用方 children 提供，定义处没有业务语义",
  },
];

const CONTROL_TAGS = new Set([
  "button",
  "Button",
  "ActionControl",
  "DialogClose",
  "SidebarMenuButton",
  "TabsTrigger",
  "summary",
]);

function lucideNames(sourceFile) {
  const names = new Set();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const spec = statement.moduleSpecifier;
    if (!ts.isStringLiteral(spec)) continue;
    if (!/lucide-react$/.test(spec.text)) continue;
    const clause = statement.importClause;
    if (!clause?.namedBindings || !ts.isNamedImports(clause.namedBindings))
      continue;
    for (const binding of clause.namedBindings.elements)
      names.add(binding.name.text);
  }
  return names;
}

function walkFiles(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (
      entry === "ui" &&
      relative(root, dir) === "components"
    )
      continue;
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      if (entry === "node_modules" || entry === "dist" || entry === ".next")
        continue;
      walkFiles(path, files);
    } else if (/\.tsx$/.test(entry)) files.push(path);
  }
  return files;
}

function tagName(node) {
  const name = node.tagName;
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isJsxNamespacedName(name))
    return `${name.namespace.text}:${name.name.text}`;
  if (ts.isPropertyAccessExpression(name)) return name.getText();
  return "";
}

function attrMap(node) {
  const map = new Map();
  for (const attr of node.attributes.properties) {
    if (!ts.isJsxAttribute(attr) || !ts.isIdentifier(attr.name)) continue;
    const key = attr.name.text;
    let value = true;
    if (attr.initializer) {
      if (ts.isStringLiteral(attr.initializer)) value = attr.initializer.text;
      else if (ts.isJsxExpression(attr.initializer) && attr.initializer.expression)
        value = attr.initializer.expression.getText();
      else value = attr.initializer.getText();
    }
    map.set(key, value);
  }
  return map;
}

function collectTextAndIcons(node, into, lucide) {
  if (!node) return;
  if (ts.isJsxText(node)) {
    const text = node.getText().replace(/\s+/g, " ").trim();
    if (text) into.texts.push(text);
    return;
  }
  if (ts.isJsxExpression(node) && node.expression) {
    const inner = { texts: [], icons: [] };
    collectTextAndIcons(node.expression, inner, lucide);
    if (inner.texts.length) into.texts.push(...inner.texts);
    if (inner.icons.length) into.icons.push(...inner.icons);
    if (
      !inner.texts.length &&
      !inner.icons.length &&
      !ts.isJsxElement(node.expression) &&
      !ts.isJsxSelfClosingElement(node.expression) &&
      !ts.isJsxFragment(node.expression)
    )
      into.texts.push("{label}");
    return;
  }
  if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
    const name = tagName(node);
    if (
      name === "svg" ||
      lucide.has(name) ||
      /Icon$/.test(name) ||
      name === "n.icon"
    )
      into.icons.push(name);
    const attrs = attrMap(node);
    const className = String(attrs.get("className") || "");
    if (/\blucide\b|\bcontrol-icon\b/.test(className)) into.icons.push(name);
  }
  ts.forEachChild(node, (child) => collectTextAndIcons(child, into, lucide));
}

function isControl(node) {
  const name = tagName(node);
  if (CONTROL_TAGS.has(name)) return true;
  const attrs = attrMap(node);
  if (attrs.get("role") === "button") return true;
  if (name === "a") {
    const className = String(attrs.get("className") || "");
    if (
      attrs.has("onClick") &&
      /(button|btn|primary|toolbar|action)/i.test(className)
    )
      return true;
  }
  return false;
}

function lineOf(sourceFile, node) {
  return (
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
  );
}

function ariaLabel(attrs) {
  const label = attrs.get("aria-label");
  if (typeof label === "string" && label.trim()) return label;
  const labelled = attrs.get("aria-labelledby");
  if (typeof labelled === "string" && labelled.trim()) return labelled;
  return "";
}

export function scanClickableControls(base = root) {
  const exemptions = new Map(
    CLICKABLE_ICON_EXEMPTIONS.map((item) => [item.file.replaceAll("\\", "/"), item]),
  );
  const missing = [];
  const unlabeledIconOnly = [];
  const scanned = [];
  for (const file of walkFiles(join(base, "app")).concat(
    walkFiles(join(base, "components")),
  )) {
    const rel = relative(base, file).replaceAll("\\", "/");
    if (exemptions.has(rel)) continue;
    if (rel.startsWith("tests/")) continue;
    const text = readFileSync(file, "utf8");
    const sourceFile = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const lucide = lucideNames(sourceFile);
    const visit = (node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        if (isControl(node)) {
          const parent = node.parent;
          const bucket = { texts: [], icons: [] };
          if (ts.isJsxSelfClosingElement(node))
            collectTextAndIcons(node, bucket, lucide);
          else if (ts.isJsxElement(parent) && parent.openingElement === node) {
            collectTextAndIcons(parent, bucket, lucide);
          } else collectTextAndIcons(node, bucket, lucide);
          const attrs = attrMap(node);
          const label = [...bucket.texts, ariaLabel(attrs)]
            .filter(Boolean)
            .join(" ")
            .slice(0, 80);
          scanned.push({ file: rel, line: lineOf(sourceFile, node), label });
          if (!bucket.icons.length) {
            missing.push({
              file: rel,
              line: lineOf(sourceFile, node),
              tag: tagName(node),
              label: label || "(no visible text)",
            });
          } else if (!bucket.texts.length && !ariaLabel(attrs)) {
            unlabeledIconOnly.push({
              file: rel,
              line: lineOf(sourceFile, node),
              tag: tagName(node),
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return { missing, unlabeledIconOnly, scanned, exemptions: CLICKABLE_ICON_EXEMPTIONS };
}
