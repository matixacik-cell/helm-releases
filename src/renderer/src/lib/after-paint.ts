/** Give the optimistic chat a frame before starting backend work. A hidden window might skip frames. */
export function afterPaint(): Promise<void> {
  if (typeof requestAnimationFrame !== 'function') return Promise.resolve()
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timeout)
      cancelAnimationFrame(frame)
      resolve()
    }
    const timeout = setTimeout(finish, 100)
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(finish)
    })
  })
}
