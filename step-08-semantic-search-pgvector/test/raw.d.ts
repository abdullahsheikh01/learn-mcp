// Vite turns `import text from "./file.md?raw"` into the file's text.
declare module "*?raw" {
  const text: string;
  export default text;
}
