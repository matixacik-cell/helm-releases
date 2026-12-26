declare module 'pdfmake/build/pdfmake.min.js' {
  const maker: {
    addVirtualFileSystem(fonts: Record<string, string>): void
    createPdf(definition: {
      info: { title: string }
      content: { text: string; fontSize?: number; bold?: boolean; margin: [number, number, number, number] }[]
    }): { getBuffer(fn: (bytes: Uint8Array) => void): void }
  }
  export default maker
}

declare module 'pdfmake/build/vfs_fonts.js' {
  const fonts: Record<string, string>
  export default fonts
}
