export type Theme = "paper" | "ink" | "jade" | "ember";

export interface ThemeOption {
  id: Theme;
  label: string;
  description: string;
  scheme: "light" | "dark";
  metaColor: string;
}

export const THEMES: ThemeOption[] = [
  { id: "paper", label: "纸白", description: "暖纸与墨色", scheme: "light", metaColor: "#1f1d1a" },
  { id: "ink", label: "墨黑", description: "低光环境阅读", scheme: "dark", metaColor: "#141210" },
  { id: "jade", label: "青瓷", description: "冷调石绿", scheme: "light", metaColor: "#16241f" },
  { id: "ember", label: "炭火", description: "深棕与琥珀", scheme: "dark", metaColor: "#17100c" }
];

export function normalizeTheme(value: unknown): Theme {
  if (value === "paper" || value === "ink" || value === "jade" || value === "ember") {
    return value;
  }
  if (value === "light") return "paper";
  if (value === "dark") return "ink";
  return "paper";
}

export function themeOption(theme: Theme): ThemeOption {
  return THEMES.find((item) => item.id === theme) ?? THEMES[0]!;
}

export function nextTheme(theme: Theme): Theme {
  const index = THEMES.findIndex((item) => item.id === theme);
  return THEMES[(index + 1) % THEMES.length]!.id;
}