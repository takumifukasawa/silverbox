/** Vite's `?url&inline`: the file as a base64 `data:` URL, bundled into the output. */
declare module '*.icc?url&inline' {
  const dataUrl: string;
  export default dataUrl;
}
