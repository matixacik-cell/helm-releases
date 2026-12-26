/** The quiet button under capped code, tool output or a diff. */
export function ShowAllLines({ lines, onClick }: { lines: number; onClick: () => void }) {
  return (
    <button
      type="button"
      data-show-all-lines
      onClick={onClick}
      className="flex h-[28px] w-full items-center justify-center border-t border-line text-[12px] text-fg3 hover:text-fg"
    >
      Show all {lines.toLocaleString()} lines
    </button>
  )
}
