export const leaveDocumentTypes = ['application/pdf', 'image/jpeg', 'image/png'] as const
export const maxLeaveDocuments = 3
export const maxLeaveDocumentBytes = 2 * 1024 * 1024

export async function readLeaveDocuments(fields: FormData) {
  const files = fields.getAll('supporting_documents').filter(
    (entry): entry is File => entry instanceof File && entry.name.length > 0
  )
  if (files.length > maxLeaveDocuments) throw new Error('Choose up to three supporting documents.')
  for (const file of files) {
    if (!leaveDocumentTypes.some(type => type === file.type) || !file.size || file.size > maxLeaveDocumentBytes) {
      throw new Error('Each supporting document must be a PDF, JPG or PNG of up to 2 MB.')
    }
  }
  return Promise.all(files.map(file => new Promise<{name:string; type:string; content:string}>((resolve,reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not read the selected document. Please select it again.'))
    reader.onload = () => resolve({
      name: file.name,
      type: file.type,
      content: String(reader.result).split(',')[1]
    })
    reader.readAsDataURL(file)
  })))
}
