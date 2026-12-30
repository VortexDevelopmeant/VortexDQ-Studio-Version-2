/**
 * Translates from English into one language. Runs as a process of its own, started by
 * `app/services/speech/translator.ts`, because it takes time and memory.
 * `bergamot.js` and `bergamot.wasm` next to it are the translator of Firefox (MPL-2.0).
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/** Firefox has faster versions of these. The translator has its own ones as well. */
const FALLBACKS = {
  int8_prepare_a: 'int8PrepareAFallback',
  int8_prepare_b: 'int8PrepareBFallback',
  int8_prepare_b_from_transposed: 'int8PrepareBFromTransposedFallback',
  int8_prepare_b_from_quantized_transposed: 'int8PrepareBFromQuantizedTransposedFallback',
  int8_prepare_bias: 'int8PrepareBiasFallback',
  int8_multiply_and_add_bias: 'int8MultiplyAndAddBiasFallback',
  int8_select_columns_of_b: 'int8SelectColumnsOfBFallback',
};

const CONFIG = `beam-size: 1
normalize: 1.0
word-penalty: 0
cpu-threads: 0
gemm-precision: int8shiftAlphaAll
skip-cost: true
alignment: soft
quiet: true
quiet-translation: true
max-length-break: 128
mini-batch-words: 1024
workspace: 128
max-length-factor: 2.0
`;

// Outside Electron, in a test, it is a normal child process
const studio = process.parentPort;
const send = message => (studio ? studio.postMessage(message) : process.send(message));

let service = null;
let model = null;

function start(files) {
  const read = (file, alignment) => {
    const bytes = fs.readFileSync(file);
    const memory = new Module.AlignedMemory(bytes.length, alignment);
    memory.getByteArrayView().set(bytes);
    return memory;
  };
  global.Module = {
    instantiateWasm(info, accept) {
      const gemm = {};
      Object.keys(FALLBACKS).forEach(name => {
        gemm[name] = (...args) => Module.asm[FALLBACKS[name]](...args);
      });
      WebAssembly.instantiate(fs.readFileSync(path.join(__dirname, 'bergamot.wasm')), {
        ...info,
        wasm_gemm: gemm,
      }).then(({ instance }) => accept(instance), fail);
      return {};
    },
    onRuntimeInitialized() {
      try {
        const vocabs = new Module.AlignedMemoryList();
        files.vocabs.forEach(file => vocabs.push_back(read(file, 64)));
        const [words, list] = [read(files.model, 256), read(files.lex, 64)];
        model = new Module.TranslationModel(CONFIG, words, list, vocabs, null);
        service = new Module.BlockingService({ cacheSize: 0 });
        send({ ready: true });
      } catch (e) {
        fail(e);
      }
    },
  };
  vm.runInThisContext(fs.readFileSync(path.join(__dirname, 'bergamot.js'), 'utf8'));
}

function translate(texts) {
  const input = new Module.VectorString();
  const options = new Module.VectorResponseOptions();
  texts.forEach(text => {
    input.push_back(text);
    options.push_back({ alignment: false, html: false, qualityScores: false });
  });
  const answers = service.translate(model, input, options);
  const translated = texts.map((_, i) => answers.get(i).getTranslatedText());
  [answers, input, options].forEach(list => list.delete());
  return translated;
}

function fail(e) {
  send({ error: String(e) });
}

function receive(message) {
  if (message.files) {
    start(message.files);
    return;
  }
  try {
    send({ id: message.id, texts: translate(message.texts) });
  } catch (e) {
    send({ id: message.id, error: String(e) });
  }
}

if (studio) studio.on('message', event => receive(event.data));
else process.on('message', receive);
