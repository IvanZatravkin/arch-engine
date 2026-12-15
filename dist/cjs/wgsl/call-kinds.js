"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isWgslConstructor = exports.isWgslBuiltin = void 0;
/** Purpose: Classify syntactic WGSL call names when Naga did not provide a call witness. */
const builtins = new Set([
    "abs", "acos", "acosh", "all", "any", "arrayLength", "asin", "asinh", "atan", "atan2", "atanh",
    "ceil", "clamp", "cos", "cosh", "countLeadingZeros", "countOneBits", "countTrailingZeros", "cross",
    "degrees", "determinant", "distance", "dot", "dot4I8Packed", "dot4U8Packed", "exp", "exp2", "extractBits", "faceForward", "firstLeadingBit",
    "firstTrailingBit", "floor", "fma", "fract", "frexp", "insertBits", "inverseSqrt", "ldexp", "length",
    "log", "log2", "max", "min", "mix", "modf", "normalize", "pack2x16float", "pack2x16snorm",
    "pack2x16unorm", "pack4x8snorm", "pack4x8unorm", "pack4xI8", "pack4xU8", "pow", "quantizeToF16",
    "radians", "reflect", "refract", "reverseBits", "round", "saturate", "select", "sign", "sin", "sinh",
    "smoothstep", "sqrt", "step", "tan", "tanh", "transpose", "trunc", "unpack2x16float",
    "unpack2x16snorm", "unpack2x16unorm", "unpack4x8snorm", "unpack4x8unorm", "unpack4xI8", "unpack4xU8",
    "textureBarrier", "workgroupBarrier", "storageBarrier", "subgroupBarrier", "subgroupBallot",
    "subgroupBroadcastFirst", "subgroupBroadcast", "subgroupShuffle", "subgroupShuffleDown", "subgroupShuffleUp",
    "subgroupShuffleXor", "subgroupAdd", "subgroupMul", "subgroupMin", "subgroupMax", "subgroupAnd", "subgroupOr",
    "subgroupXor", "subgroupInclusiveAdd", "subgroupInclusiveMul", "subgroupInclusiveMin", "subgroupInclusiveMax",
    "subgroupExclusiveAdd", "subgroupExclusiveMul", "subgroupExclusiveMin", "subgroupExclusiveMax",
    "textureDimensions", "textureNumLayers", "textureNumLevels", "textureNumSamples", "textureSample",
    "textureSampleBias", "textureSampleCompare", "textureSampleCompareLevel", "textureSampleGrad", "textureSampleLevel",
    "textureSampleBaseClampToEdge", "textureGather", "textureGatherCompare", "textureLoad", "textureStore",
    "textureAtomicLoad", "textureAtomicStore", "textureAtomicAdd", "textureAtomicSub", "textureAtomicMax",
    "textureAtomicMin", "textureAtomicAnd", "textureAtomicOr", "textureAtomicXor", "textureAtomicExchange",
    "textureAtomicCompareExchangeWeak", "atomicLoad", "atomicStore", "atomicAdd", "atomicSub", "atomicMax",
    "atomicMin", "atomicAnd", "atomicOr", "atomicXor", "atomicExchange", "atomicCompareExchangeWeak",
    "workgroupUniformLoad", "bitcast", "dpdx", "dpdy", "fwidth", "dpdxCoarse", "dpdyCoarse", "fwidthCoarse",
    "dpdxFine", "dpdyFine", "fwidthFine", "pack4xI8Clamp", "pack4xU8Clamp", "subgroupAll", "subgroupAny",
]);
const scalarConstructors = new Set(["bool", "f16", "f32", "i32", "u32"]);
const vectorConstructors = new Set(["vec2", "vec3", "vec4", "vec2f", "vec3f", "vec4f", "vec2h", "vec3h", "vec4h", "vec2i", "vec3i", "vec4i", "vec2u", "vec3u", "vec4u"]);
const matrixConstructors = new Set(["mat2x2f", "mat2x3f", "mat2x4f", "mat3x2f", "mat3x3f", "mat3x4f", "mat4x2f", "mat4x3f", "mat4x4f", "mat2x2h", "mat2x3h", "mat2x4h", "mat3x2h", "mat3x3h", "mat3x4h", "mat4x2h", "mat4x3h", "mat4x4h"]);
const isWgslBuiltin = (name) => builtins.has(name);
exports.isWgslBuiltin = isWgslBuiltin;
const isWgslConstructor = (name, types) => types.get(name) === 1 || scalarConstructors.has(name) || vectorConstructors.has(name) || matrixConstructors.has(name) ||
    /^vec[234]<.+>$/u.test(name) || /^mat[234]x[234](?:[fh])?$/u.test(name) || /^mat[234]x[234]<.+>$/u.test(name) ||
    name === "array" || name.startsWith("array<");
exports.isWgslConstructor = isWgslConstructor;
