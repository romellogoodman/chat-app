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

/** Curated icons; `keywords` are for the picker's search. */
export const PROJECT_ICONS: { id: string; name: string; Icon: LucideIcon; keywords: string }[] = [
  { id: "code", name: "Code", Icon: Code, keywords: "dev programming software" },
  { id: "terminal", name: "Terminal", Icon: Terminal, keywords: "shell cli command" },
  { id: "server", name: "Server", Icon: Server, keywords: "backend infra hosting" },
  { id: "database", name: "Database", Icon: Database, keywords: "data sql storage" },
  { id: "bot", name: "Bot", Icon: Bot, keywords: "ai agent robot assistant" },
  { id: "rocket", name: "Rocket", Icon: Rocket, keywords: "launch startup ship" },
  { id: "sparkles", name: "Sparkles", Icon: Sparkles, keywords: "ai magic ideas" },
  { id: "book", name: "Book", Icon: BookOpen, keywords: "reading notes writing" },
  { id: "graduation", name: "Study", Icon: GraduationCap, keywords: "school learn course university" },
  { id: "pen", name: "Pen", Icon: PenTool, keywords: "design writing draw" },
  { id: "palette", name: "Palette", Icon: Palette, keywords: "art design color paint" },
  { id: "camera", name: "Camera", Icon: Camera, keywords: "photo video" },
  { id: "music", name: "Music", Icon: Music, keywords: "audio song" },
  { id: "briefcase", name: "Work", Icon: Briefcase, keywords: "job business office" },
  { id: "house", name: "Home", Icon: House, keywords: "home family personal" },
  { id: "hammer", name: "Hammer", Icon: Hammer, keywords: "build tools diy" },
  { id: "plane", name: "Travel", Icon: Plane, keywords: "trip flight vacation" },
  { id: "map", name: "Map", Icon: Map, keywords: "places trip" },
  { id: "compass", name: "Compass", Icon: Compass, keywords: "explore direction" },
  { id: "chef", name: "Cooking", Icon: ChefHat, keywords: "food recipes kitchen" },
  { id: "coffee", name: "Coffee", Icon: Coffee, keywords: "cafe break" },
  { id: "leaf", name: "Leaf", Icon: Leaf, keywords: "nature plant garden" },
  { id: "sprout", name: "Sprout", Icon: Sprout, keywords: "garden grow plant" },
  { id: "dumbbell", name: "Fitness", Icon: Dumbbell, keywords: "gym health workout" },
  { id: "game", name: "Games", Icon: Gamepad2, keywords: "play gaming" },
  { id: "heart", name: "Heart", Icon: Heart, keywords: "love health personal" },
  { id: "star", name: "Star", Icon: Star, keywords: "favorite important" },
  { id: "flame", name: "Flame", Icon: Flame, keywords: "hot urgent fire" },
  { id: "zap", name: "Zap", Icon: Zap, keywords: "fast energy quick" },
  { id: "globe", name: "Globe", Icon: Globe, keywords: "world web language travel" },
];

/** Presets; each one's hue and chroma live in globals.css under `[data-project-color="<id>"]`
 *  (OKLCH, so they share one lightness in each theme). The picker draws its swatch from them. */
export const PROJECT_COLORS: { id: string; name: string }[] = [
  { id: "rose", name: "Rose" },
  { id: "coral", name: "Coral" },
  { id: "terracotta", name: "Terracotta" },
  { id: "amber", name: "Amber" },
  { id: "olive", name: "Olive" },
  { id: "moss", name: "Moss" },
  { id: "teal", name: "Teal" },
  { id: "denim", name: "Denim" },
  { id: "cobalt", name: "Cobalt" },
  { id: "plum", name: "Plum" },
  { id: "mauve", name: "Mauve" },
  { id: "stone", name: "Stone" },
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
