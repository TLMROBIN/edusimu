export const coursewareCategories = [
  { value: 'demonstration', label: '演示动画' },
  { value: 'lesson', label: '授课课件' },
  { value: 'virtual_lab', label: '虚拟实验台' }
]

export const coursewareCategoryLabel = (category) =>
  coursewareCategories.find(option => option.value === category)?.label || ''
