export interface HelperApp {
  dir: string[]
  plist: string[]
  icon: string[]
  id: string
  app: string
  exe: string
}
export declare const NATIVE_DIR: string[]
export declare const HELPERS: { helm: HelperApp }
export declare function swiftSources(root: string): string[]
export declare function sourceHash(root: string, helper?: HelperApp): string
