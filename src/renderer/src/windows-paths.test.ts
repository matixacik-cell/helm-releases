import { describe, expect, it } from 'vitest'
import { baseName } from './components/composer/attachments'
import { fileUrl } from './components/ArtifactCard'
import { projectFromPath } from './state/controller'

describe('Windows paths in the UI', () => {
  it('names come from the last part of a Mac or Windows path', () => {
    expect(baseName('C:\\Users\\you\\Pictures\\shot.png')).toBe('shot.png')
    expect(baseName('/Users/you/shot.png')).toBe('shot.png')
    expect(projectFromPath('C:\\Users\\you\\Projects\\bakery\\').name).toBe('bakery')
    expect(projectFromPath('/Users/you/Projects/bakery').name).toBe('bakery')
  })
  it('file links work for both', () => {
    expect(fileUrl('C:\\Users\\you\\My Site\\index.html')).toBe('file:///C:/Users/you/My%20Site/index.html')
    expect(fileUrl('/Users/you/My Site/index.html')).toBe('file:///Users/you/My%20Site/index.html')
  })
})
