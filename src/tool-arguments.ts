export function validateArguments (args: any, schema: any): void {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('工具参数必须是对象')
  for (const key of schema.required || []) if (!(key in args)) throw new Error(`工具参数缺少 ${key}`)
  for (const [key, value] of Object.entries(args)) {
    const property = schema.properties?.[key]
    if (!Object.prototype.hasOwnProperty.call(schema.properties || {}, key) || !property) throw new Error(`未知工具参数 ${key}`)
    if (property.type === 'integer' ? !Number.isInteger(value) : property.type === 'array' ? !Array.isArray(value) : typeof value !== property.type) throw new Error(`工具参数 ${key} 类型错误`)
    if (property.enum && !property.enum.includes(value)) throw new Error(`工具参数 ${key} 的值无效`)
    if (typeof value === 'number' && (value < (property.minimum ?? -Infinity) || value > (property.maximum ?? Infinity))) throw new Error(`工具参数 ${key} 超出范围`)
    if (typeof value === 'string' && value.length > Math.min(10000, property.maxLength ?? 10000)) throw new Error(`工具参数 ${key} 过长`)
  }
}
