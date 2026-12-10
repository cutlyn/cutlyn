// Turns the official Real-ESRGAN "realesr-general-x4v3.pth" (PyTorch weights, BSD-3, xinntao/Real-ESRGAN v0.2.5.0)
// into an ONNX model Cutlyn's AI runtime can run, without needing Python or PyTorch.
//
// The network (SRVGGNetCompact): conv 3→64 + PReLU, 32 × (conv 64→64 + PReLU), conv 64→48, pixel shuffle ×4,
// plus the input enlarged ×4 (nearest). Input / output: float32 RGB 0..1, [1, 3, H, W] → [1, 3, 4H, 4W].
//
//   node scripts/convert-upscaler.cjs <in.pth> <out.onnx>
const fs = require("fs");
const { readZip } = require("../electron/zip.cjs");

// ------------------------------------------------------------------ a tiny reader for PyTorch's pickle
// Handles only what torch.save writes for a plain dict of tensors.
function unpickle(buf, storage) {
  let i = 0; const stack = [], marks = [], memo = new Map();
  const u8 = () => buf[i++], u16 = () => { const v = buf.readUInt16LE(i); i += 2; return v; }, u32 = () => { const v = buf.readUInt32LE(i); i += 4; return v; };
  const popMark = () => { const m = marks.pop(); return stack.splice(m); };
  const G = (mod, name) => ({ global: `${mod}.${name}` });
  for (;;) {
    const op = String.fromCharCode(u8());
    switch (op) {
      case "\x80": u8(); break;                                  // PROTO
      case "}": stack.push(new Map()); break;                   // EMPTY_DICT
      case ")": stack.push([]); break;                          // EMPTY_TUPLE
      case "(": marks.push(stack.length); break;                // MARK
      case "q": memo.set(u8(), stack[stack.length - 1]); break; // BINPUT
      case "r": memo.set(u32(), stack[stack.length - 1]); break;// LONG_BINPUT
      case "h": stack.push(memo.get(u8())); break;              // BINGET
      case "j": stack.push(memo.get(u32())); break;             // LONG_BINGET
      case "X": { const n = u32(); stack.push(buf.toString("utf8", i, i + n)); i += n; break; } // BINUNICODE
      case "K": stack.push(u8()); break;                        // BININT1
      case "M": stack.push(u16()); break;                       // BININT2
      case "J": stack.push(buf.readInt32LE(i)); i += 4; break;  // BININT
      case "\x89": stack.push(false); break;                    // NEWFALSE
      case "\x88": stack.push(true); break;                     // NEWTRUE
      case "N": stack.push(null); break;                        // NONE
      case "c": {                                               // GLOBAL "module\nname\n"
        const a = buf.indexOf(10, i), b = buf.indexOf(10, a + 1);
        stack.push(G(buf.toString("utf8", i, a), buf.toString("utf8", a + 1, b))); i = b + 1; break;
      }
      case "t": stack.push(popMark()); break;                   // TUPLE
      case "\x85": stack.push([stack.pop()]); break;            // TUPLE1
      case "\x86": { const b = stack.pop(), a = stack.pop(); stack.push([a, b]); break; } // TUPLE2
      case "Q": { const pid = stack.pop(); stack.push({ storage: pid[2], dtype: pid[1].global }); break; } // BINPERSID
      case "R": {                                               // REDUCE
        const args = stack.pop(), fn = stack.pop();
        if (fn.global === "collections.OrderedDict") stack.push(new Map());
        else if (fn.global === "torch._utils._rebuild_tensor_v2") {
          const [st, off, size, stride] = args;
          if (st.dtype !== "torch.FloatStorage") throw new Error("only float32 weights are supported");
          const n = size.reduce((a, b) => a * b, 1);
          let want = 1; for (let k = size.length - 1; k >= 0; k--) { if (size[k] > 1 && stride[k] !== want) throw new Error("non-contiguous tensor"); want *= size[k]; }
          const raw = storage(st.storage);
          stack.push({ dims: size, data: raw.subarray(off * 4, (off + n) * 4) });
        } else throw new Error("unexpected " + fn.global);
        break;
      }
      case "b": stack.pop(); break;                             // BUILD (state of an OrderedDict: ignore)
      case "s": { const v = stack.pop(), k = stack.pop(); stack[stack.length - 1].set(k, v); break; } // SETITEM
      case "u": { const items = popMark(), d = stack[stack.length - 1]; for (let k = 0; k < items.length; k += 2) d.set(items[k], items[k + 1]); break; } // SETITEMS
      case ".": return stack.pop();                             // STOP
      default: throw new Error(`unsupported pickle opcode 0x${op.charCodeAt(0).toString(16)} at ${i - 1}`);
    }
  }
}

// ------------------------------------------------------------------ a tiny protobuf writer for ONNX
const varint = (n) => { const out = []; let v = BigInt(n); if (v < 0n) v += 1n << 64n; do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v); return Buffer.from(out); };
const key = (f, wt) => varint((f << 3) | wt);
const fInt = (f, n) => Buffer.concat([key(f, 0), varint(n)]);
const fBytes = (f, b) => { b = Buffer.isBuffer(b) ? b : Buffer.from(b, "utf8"); return Buffer.concat([key(f, 2), varint(b.length), b]); };
const fFloat = (f, x) => { const b = Buffer.alloc(4); b.writeFloatLE(x); return Buffer.concat([key(f, 5), b]); };
const msg = (...parts) => Buffer.concat(parts.flat());

const FLOAT = 1, INT64 = 7;
const tensor = (name, dims, data, type = FLOAT) => msg(dims.map((d) => fInt(1, d)), fInt(2, type), fBytes(8, name), fBytes(9, data));
// AttributeProto: name 1, f 2, i 3, s 4, ints 8, type 20 (FLOAT 1, INT 2, STRING 3, INTS 7)
const attrI = (n, v) => msg(fBytes(1, n), fInt(3, v), fInt(20, 2));
const attrInts = (n, vs) => msg(fBytes(1, n), vs.map((v) => fInt(8, v)), fInt(20, 7));
const attrS = (n, s) => msg(fBytes(1, n), fBytes(4, s), fInt(20, 3));
// NodeProto: input 1, output 2, name 3, op_type 4, attribute 5
const node = (op, ins, outs, name, attrs = []) => msg(ins.map((x) => fBytes(1, x)), outs.map((x) => fBytes(2, x)), fBytes(3, name), fBytes(4, op), attrs.map((a) => fBytes(5, a)));
// ValueInfoProto with a 4-D float tensor whose sizes may be named (dynamic)
const dim = (d) => (typeof d === "number" ? fBytes(1, fInt(1, d)) : fBytes(1, fBytes(2, d)));
const valueInfo = (name, dims) => msg(fBytes(1, name), fBytes(2, fBytes(1, msg(fInt(1, FLOAT), fBytes(2, msg(dims.map(dim)))))));

async function convert(inPth, outOnnx) {
  const entries = await readZip(inPth, 64 * 1024 * 1024, 64 * 1024 * 1024);
  const byName = new Map(entries.map((e) => [e.name.replace(/^[^/]+\//, ""), e]));
  const pkl = byName.get("data.pkl"); if (!pkl) throw new Error("not a PyTorch file");
  const state = unpickle(pkl.read(), (id) => byName.get(`data/${id}`).read());
  const P = state.get("params") || state.get("params_ema") || state;
  const W = (k) => { const t = P.get(k); if (!t) throw new Error("missing " + k); return t; };

  const nodes = [], inits = [];
  const init = (name, t, dims = t.dims) => { inits.push(tensor(name, dims, t.data)); return name; };
  const conv = (x, i, out) => { nodes.push(node("Conv", [x, init(`body.${i}.weight`, W(`body.${i}.weight`)), init(`body.${i}.bias`, W(`body.${i}.bias`))], [out], `conv${i}`, [attrInts("kernel_shape", [3, 3]), attrInts("pads", [1, 1, 1, 1])])); return out; };
  const prelu = (x, i, out) => { const t = W(`body.${i}.weight`); nodes.push(node("PRelu", [x, init(`body.${i}.weight`, t, [t.dims[0], 1, 1])], [out], `prelu${i}`)); return out; };

  let x = prelu(conv("input", 0, "c0"), 1, "a1");
  let k = 2;
  while (P.has(`body.${k + 1}.weight`) && W(`body.${k + 1}.weight`).dims.length === 1) { x = prelu(conv(x, k, `c${k}`), k + 1, `a${k + 1}`); k += 2; }
  x = conv(x, k, `c${k}`);
  const scale = Math.round(Math.sqrt(W(`body.${k}.weight`).dims[0] / 3));
  nodes.push(node("DepthToSpace", [x], ["up"], "shuffle", [attrI("blocksize", scale), attrS("mode", "CRD")]));
  // the input enlarged the same way PyTorch's nearest interpolate does it
  const sc = Buffer.alloc(16); [1, 1, scale, scale].forEach((v, j) => sc.writeFloatLE(v, j * 4));
  inits.push(tensor("scales", [4], sc));
  nodes.push(node("Resize", ["input", "", "scales"], ["base"], "base", [attrS("mode", "nearest"), attrS("coordinate_transformation_mode", "asymmetric"), attrS("nearest_mode", "floor")]));
  nodes.push(node("Add", ["up", "base"], ["output"], "add"));

  // GraphProto: node 1, name 2, initializer 5, input 11, output 12
  const graph = msg(nodes.map((n) => fBytes(1, n)), fBytes(2, "realesr-general-x4v3"), inits.map((t) => fBytes(5, t)),
    fBytes(11, valueInfo("input", [1, 3, "h", "w"])), fBytes(12, valueInfo("output", [1, 3, "H", "W"])));
  // ModelProto: ir_version 1, producer_name 2, graph 7, opset_import 8
  const model = msg(fInt(1, 8), fBytes(2, "cutlyn convert-upscaler"), fBytes(7, graph), fBytes(8, msg(fBytes(1, ""), fInt(2, 17))));
  fs.writeFileSync(outOnnx, model);
  return { convs: (k / 2) + 1, scale, bytes: model.length };
}

module.exports = { convert };
if (require.main === module) {
  convert(process.argv[2], process.argv[3]).then((r) => console.log("Converted:", r), (e) => { console.error(e.message); process.exit(1); });
}
