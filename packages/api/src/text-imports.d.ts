// `import css from "./x.css" with { type: "text" }` — Bun gives the file as a string.
declare module "*.css" {
  const text: string;
  export default text;
}
