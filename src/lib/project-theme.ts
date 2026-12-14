// A project's look: an icon (or its initials) and a color preset (or none). Kept on the Project
// record. The colors are CSS variables (globals.css, `[data-project-color]`), so for now they tint
// only a project's mark; theming more of the app later can read the same variables.
import {
  BookOpen,
  Bot,
  Briefcase,
  Camera,
  ChefHat,
  Code,
  Coffee,
  Compass,
  Database,
  Dumbbell,
  Flame,
  Gamepad2,
  Globe,
  GraduationCap,
  Hammer,
  Heart,
  House,
  Leaf,
  type LucideIcon,
  Map,
  Music,
  Palette,
  PenTool,
  Plane,
  Rocket,
  Server,
  Sparkles,
  Sprout,
  Star,
  Terminal,
  Zap,
} from "lucide-react";

export const PROJECT_ICONS: { id: string; name: string; Icon: LucideIcon }[] = [
  { id: "code", name: "Code", Icon: Code },
  { id: "terminal", name: "Terminal", Icon: Terminal },
  { id: "server", name: "Server", Icon: Server },
  { id: "database", name: "Database", Icon: Database },
  { id: "bot", name: "Bot", Icon: Bot },
  { id: "rocket", name: "Rocket", Icon: Rocket },
  { id: "sparkles", name: "Sparkles", Icon: Sparkles },
  { id: "book", name: "Book", Icon: BookOpen },
  { id: "graduation", name: "Study", Icon: GraduationCap },
  { id: "pen", name: "Pen", Icon: PenTool },
  { id: "palette", name: "Palette", Icon: Palette },
  { id: "camera", name: "Camera", Icon: Camera },
  { id: "music", name: "Music", Icon: Music },
  { id: "briefcase", name: "Work", Icon: Briefcase },
  { id: "house", name: "Home", Icon: House },
  { id: "hammer", name: "Hammer", Icon: Hammer },
  { id: "plane", name: "Travel", Icon: Plane },
  { id: "map", name: "Map", Icon: Map },
  { id: "compass", name: "Compass", Icon: Compass },
  { id: "chef", name: "Cooking", Icon: ChefHat },
  { id: "coffee", name: "Coffee", Icon: Coffee },
  { id: "leaf", name: "Leaf", Icon: Leaf },
  { id: "sprout", name: "Sprout", Icon: Sprout },
  { id: "dumbbell", name: "Fitness", Icon: Dumbbell },
  { id: "game", name: "Games", Icon: Gamepad2 },
  { id: "heart", name: "Heart", Icon: Heart },
  { id: "star", name: "Star", Icon: Star },
  { id: "flame", name: "Flame", Icon: Flame },
  { id: "zap", name: "Zap", Icon: Zap },
  { id: "globe", name: "Globe", Icon: Globe },
];

/** Presets; each one's hue and saturation live in globals.css under `[data-project-color="<id>"]`.
 *  `swatch` is for the picker only. */
export const PROJECT_COLORS: { id: string; name: string; swatch: string }[] = [
  { id: "rose", name: "Rose", swatch: "hsl(335 70% 55%)" },
  { id: "coral", name: "Coral", swatch: "hsl(8 70% 58%)" },
  { id: "terracotta", name: "Terracotta", swatch: "hsl(18 55% 50%)" },
  { id: "amber", name: "Amber", swatch: "hsl(38 75% 50%)" },
  { id: "olive", name: "Olive", swatch: "hsl(70 40% 42%)" },
  { id: "moss", name: "Moss", swatch: "hsl(110 30% 42%)" },
  { id: "teal", name: "Teal", swatch: "hsl(180 45% 38%)" },
  { id: "denim", name: "Denim", swatch: "hsl(210 45% 48%)" },
  { id: "cobalt", name: "Cobalt", swatch: "hsl(230 60% 55%)" },
  { id: "plum", name: "Plum", swatch: "hsl(290 40% 48%)" },
  { id: "mauve", name: "Mauve", swatch: "hsl(320 25% 52%)" },
  { id: "stone", name: "Stone", swatch: "hsl(30 10% 50%)" },
];

export const projectIcon = (id?: string) => PROJECT_ICONS.find((i) => i.id === id);
export const projectColor = (id?: string) => PROJECT_COLORS.find((c) => c.id === id);

/** Up to two letters: the first of the first two words, or the first two of one word. */
export function initials(name: string) {
  const words = name.trim().split(/[\s\-_./]+/).filter(Boolean);
  if (!words.length) return "?";
  const letters = words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2);
  return letters.charAt(0).toUpperCase() + letters.slice(1).toLowerCase();
}
