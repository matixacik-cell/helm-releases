export interface Finding { file: string; line: number; rule: string; text?: string }
export interface WordLists { words: { word: string; re: RegExp }[]; allow: { file: RegExp; text: string; why: string }[] }
export declare function madeUp(key: string): boolean
export declare function parseWords(text: string): WordLists
export declare function checkFile(file: string, buf: Buffer, lists?: Partial<WordLists>): Finding[]
export declare function checkTree(root: string, lists?: Partial<WordLists>): { files: number; found: Finding[] }
