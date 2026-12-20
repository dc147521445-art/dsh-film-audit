/**
 * define-tool.js — `@deepseek-ai/dsh-tools` 的离线兜底实现。
 *
 * 宿主把 `@deepseek-ai/dsh-tools` 打进 app.asar，插件侧经常解析不到；
 * 如果这里 throw，apply() 会把整个插件静默吞掉 → 一个工具都不注册。
 * 所以加载顺序是：宿主包 → 环境变量 DSH_TOOLS_PATH → 本文件兜底（永不抛）。
 *
 * 兜底版只做「author spec → 宿主认的 JSON Schema」编译（规则对齐宿主
 * valueSchemaSpecToJsonSchema / parameterSchemaSpecToJsonSchema）：
 *   - property-map：属性里的 `required: true` 提升到父级 `required` 数组并从属性里删掉；
 *   - `type: 'json'` 是 author-only 节点 → 退化成只有注解的 `{}`；
 *   - `object` 必须显式写 `additionalProperties: true|false`；
 *   - `array` 的 `items` 递归编译；
 *   - 注解键只允许 description / title / default / examples。
 *
 * 不做：运行时参数校验（宿主那一层 validateJsonSchemaValue 拿不到）。
 * handler 自己兜底校验（见 src/tools/*.js），不依赖 schema 拦截错误入参。
 */

const ANNOTATION_KEYS = ['description', 'title', 'default', 'examples'];
const SCALAR_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null']);
const VALUE_TYPES = new Set([...SCALAR_TYPES, 'array', 'object', 'json']);

function isPlainRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function copyAnnotations(source, target) {
  for (const key of ANNOTATION_KEYS) {
    if (Object.hasOwn(source, key)) target[key] = source[key];
  }
}

function compilePropertyMap(map, path) {
  if (!isPlainRecord(map)) throw new Error(`${path} 必须是对象（属性名 → 值 schema）`);
  const properties = {};
  const required = [];
  for (const [key, prop] of Object.entries(map)) {
    if (!isPlainRecord(prop)) throw new Error(`${path}.${key} 必须是值 schema 对象`);
    if (Object.hasOwn(prop, 'required') && prop.required !== true) {
      throw new Error(`${path}.${key}.required 写了就只能是 true`);
    }
    if (prop.required === true) required.push(key);
    properties[key] = compileValue(prop, `${path}.${key}`);
  }
  return required.length > 0 ? { properties, required } : { properties };
}

function compileValue(spec, path) {
  if (!isPlainRecord(spec)) throw new Error(`${path} 必须是值 schema 对象`);
  const type = spec.type;
  if (type === 'oneOf') throw new Error(`${path}: 兜底编译器不支持 oneOf（本插件也没用到）`);
  if (!VALUE_TYPES.has(type)) {
    throw new Error(`${path}.type 必须是 ${[...VALUE_TYPES].join(' / ')}（收到 ${JSON.stringify(type)}）`);
  }
  const allowed = new Set([...ANNOTATION_KEYS, 'type', 'required']);
  if (type === 'object') { allowed.add('properties'); allowed.add('additionalProperties'); }
  if (type === 'array') allowed.add('items');
  if (SCALAR_TYPES.has(type)) { allowed.add('enum'); allowed.add('const'); }
  for (const key of Object.keys(spec)) {
    if (!allowed.has(key)) throw new Error(`${path}.${key} 不是宿主支持的 author spec 关键字`);
  }

  const out = {};
  if (type === 'json') {
    // author-only：任意 JSON → 只保留注解，不写 type
    copyAnnotations(spec, out);
    return out;
  }
  out.type = type;
  copyAnnotations(spec, out);

  if (type === 'object') {
    if (typeof spec.additionalProperties !== 'boolean') {
      throw new Error(`${path}.additionalProperties 必须显式写 true 或 false`);
    }
    out.additionalProperties = spec.additionalProperties;
    if (spec.properties !== undefined) {
      const compiled = compilePropertyMap(spec.properties, `${path}.properties`);
      out.properties = compiled.properties;
      if (compiled.required) out.required = compiled.required;
    }
  }
  if (type === 'array' && spec.items !== undefined) {
    out.items = compileValue(spec.items, `${path}.items`);
  }
  if (spec.enum !== undefined) {
    if (!Array.isArray(spec.enum) || spec.enum.length === 0) throw new Error(`${path}.enum 必须是非空数组`);
    out.enum = [...spec.enum];
  }
  if (Object.hasOwn(spec, 'const')) out.const = spec.const;
  return out;
}

/**
 * 编译 parameters（隐式开放对象）。
 * @param {object} spec
 * @returns {object}
 */
export function parametersToJsonSchema(spec) {
  const { properties, required } = compilePropertyMap(spec ?? {}, 'parameters');
  return { type: 'object', properties, ...(required ? { required } : {}) };
}

/**
 * 编译 output.schema。
 * @param {object} spec
 * @returns {object}
 */
export function outputSchemaToJsonSchema(spec) {
  return compileValue(spec ?? { type: 'object', additionalProperties: true }, 'schema');
}

/**
 * 与宿主 defineTool 同签名的兜底实现。
 * @param {object} options
 * @returns {object} registry-ready definition
 */
export function defineToolCompat(options) {
  if (!isPlainRecord(options)) throw new Error('defineTool: options 必须是对象');
  const { name, description, parameters, output, execute } = options;
  if (typeof name !== 'string' || !name) throw new Error('defineTool: name 必须是非空字符串');
  if (!isPlainRecord(output)) throw new Error(`defineTool(${name}): 缺 output`);
  if (typeof output.render !== 'function') throw new Error(`defineTool(${name}): output.render 必须是函数`);
  if (typeof execute !== 'function') throw new Error(`defineTool(${name}): execute 必须是函数`);
  if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
    throw new Error(`defineTool(${name}): timeoutMs 必须是正数`);
  }

  const tool = {
    name,
    description,
    parameters: parametersToJsonSchema(parameters ?? {}),
    output: {
      schema: outputSchemaToJsonSchema(output.schema ?? {}),
      render: output.render,
      ...(typeof output.presentationMeta === 'function' ? { presentationMeta: output.presentationMeta } : {}),
    },
    ...(options.deferLoading === true ? { deferLoading: true } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    async execute(args, exec) {
      return execute(args, exec);
    },
  };
  if (typeof options.isConcurrencySafe === 'function') tool.isConcurrencySafe = options.isConcurrencySafe;
  if (typeof options.projectContent === 'function') tool.projectContent = options.projectContent;
  if (typeof options.finalizeContent === 'function') tool.finalizeContent = options.finalizeContent;
  if (typeof options.presentCall === 'function') tool.presentCall = options.presentCall;
  if (typeof options.presentResult === 'function') tool.presentResult = options.presentResult;
  return tool;
}
