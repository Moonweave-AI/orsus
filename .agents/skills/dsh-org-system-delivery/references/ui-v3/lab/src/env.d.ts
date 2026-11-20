declare module '*.module.css' { const classes: Record<string, string>; export default classes }
declare module '*.css'
interface ImportMeta { glob(pattern: string, opts?: { eager?: boolean }): Record<string, unknown> }

/** Vite build flags read by the lab (subset of vite/client). */
interface ImportMetaEnv { readonly PROD: boolean }
interface ImportMeta { readonly env: ImportMetaEnv }
