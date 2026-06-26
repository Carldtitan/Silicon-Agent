// Verilog / SystemVerilog language support for Monaco.
//
// Registers a custom Monarch tokenizer for syntax highlighting, a language
// configuration for bracket matching, and a folding range provider for block
// constructs (module/endmodule, begin/end, function/endfunction, task/endtask).
//
// The folding logic itself lives in `codeEditorUtils` so it can be tested
// independently of Monaco.

import type { Monaco } from "@monaco-editor/react";
import { computeVerilogFoldingRanges } from "./codeEditorUtils";

export const VERILOG_LANGUAGE_ID = "verilog";

// Verilog / SystemVerilog reserved keywords for highlighting.
const VERILOG_KEYWORDS = [
  "module", "endmodule", "input", "output", "inout", "wire", "reg", "logic",
  "integer", "real", "time", "parameter", "localparam", "assign", "always",
  "always_comb", "always_ff", "always_latch", "initial", "begin", "end",
  "if", "else", "case", "casex", "casez", "endcase", "default", "for",
  "while", "repeat", "forever", "function", "endfunction", "task", "endtask",
  "generate", "endgenerate", "genvar", "posedge", "negedge", "or", "and",
  "not", "nand", "nor", "xor", "xnor", "buf", "bufif0", "bufif1", "notif0",
  "notif1", "wand", "wor", "tri", "supply0", "supply1", "signed", "unsigned",
  "automatic", "static", "typedef", "struct", "union", "enum", "package",
  "endpackage", "import", "export", "interface", "endinterface", "modport",
  "class", "endclass", "extends", "virtual", "pure", "ref", "const", "bit",
  "byte", "shortint", "int", "longint", "shortreal", "void", "string",
  "fork", "join", "join_any", "join_none", "wait", "disable", "force",
  "release", "assert", "assume", "cover", "property", "endproperty",
  "sequence", "endsequence", "covergroup", "endgroup", "return", "break",
  "continue", "unique", "priority", "do", "defparam", "specify", "endspecify",
];

// Built-in data type keywords (subset highlighted distinctly).
const VERILOG_TYPE_KEYWORDS = [
  "wire", "reg", "logic", "integer", "real", "time", "bit", "byte",
  "shortint", "int", "longint", "shortreal", "void", "string",
];

/**
 * Register the Verilog language with Monaco: id, Monarch tokenizer, language
 * configuration (brackets/auto-closing/comments), and a folding provider.
 *
 * Safe to call multiple times; registration is skipped if the language already
 * exists.
 */
export function registerVerilogLanguage(monaco: Monaco): void {
  const alreadyRegistered = monaco.languages
    .getLanguages()
    .some((lang: { id: string }) => lang.id === VERILOG_LANGUAGE_ID);
  if (alreadyRegistered) {
    return;
  }

  monaco.languages.register({
    id: VERILOG_LANGUAGE_ID,
    extensions: [".v", ".sv", ".vh", ".svh"],
    aliases: ["Verilog", "SystemVerilog", "verilog"],
  });

  monaco.languages.setLanguageConfiguration(VERILOG_LANGUAGE_ID, {
    comments: {
      lineComment: "//",
      blockComment: ["/*", "*/"],
    },
    brackets: [
      ["{", "}"],
      ["[", "]"],
      ["(", ")"],
    ],
    autoClosingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: '"', close: '"', notIn: ["string"] },
    ],
    surroundingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: '"', close: '"' },
    ],
  });

  monaco.languages.setMonarchTokensProvider(VERILOG_LANGUAGE_ID, {
    defaultToken: "",
    keywords: VERILOG_KEYWORDS,
    typeKeywords: VERILOG_TYPE_KEYWORDS,
    operators: [
      "=", ">", "<", "!", "~", "?", ":", "==", "<=", ">=", "!=", "&&", "||",
      "++", "--", "+", "-", "*", "/", "&", "|", "^", "%", "<<", ">>", "===",
      "!==", "<<<", ">>>", "<=", "=>",
    ],
    symbols: /[=><!~?:&|+\-*/^%]+/,

    tokenizer: {
      root: [
        // System tasks / functions: $display, $finish, etc.
        [/\$[a-zA-Z_]\w*/, "predefined"],
        // Compiler directives: `define, `include, `timescale, etc.
        [/`[a-zA-Z_]\w*/, "keyword.directive"],
        // Identifiers and keywords.
        [
          /[a-zA-Z_]\w*/,
          {
            cases: {
              "@typeKeywords": "type",
              "@keywords": "keyword",
              "@default": "identifier",
            },
          },
        ],
        // Whitespace and comments.
        { include: "@whitespace" },
        // Sized/based numbers: 4'b1010, 8'hFF, 16'd255.
        [/\d+'[bBoOdDhH][0-9a-fA-FxXzZ_]+/, "number"],
        [/'[bBoOdDhH][0-9a-fA-FxXzZ_]+/, "number"],
        // Decimal and real numbers.
        [/\d[\d_]*\.\d[\d_]*([eE][-+]?\d+)?/, "number.float"],
        [/\d[\d_]*/, "number"],
        // Delimiters and operators.
        [/[{}()[\]]/, "@brackets"],
        [
          /@symbols/,
          {
            cases: {
              "@operators": "operator",
              "@default": "",
            },
          },
        ],
        // Strings.
        [/"([^"\\]|\\.)*$/, "string.invalid"],
        [/"/, { token: "string.quote", bracket: "@open", next: "@string" }],
        [/[;,.]/, "delimiter"],
      ],

      whitespace: [
        [/[ \t\r\n]+/, ""],
        [/\/\*/, "comment", "@comment"],
        [/\/\/.*$/, "comment"],
      ],

      comment: [
        [/[^/*]+/, "comment"],
        [/\*\//, "comment", "@pop"],
        [/[/*]/, "comment"],
      ],

      string: [
        [/[^\\"]+/, "string"],
        [/\\./, "string.escape"],
        [/"/, { token: "string.quote", bracket: "@close", next: "@pop" }],
      ],
    },
  });

  monaco.languages.registerFoldingRangeProvider(VERILOG_LANGUAGE_ID, {
    provideFoldingRanges(model: { getLinesContent(): string[] }) {
      const lines = model.getLinesContent();
      return computeVerilogFoldingRanges(lines).map((range) => ({
        start: range.start,
        end: range.end,
        kind: monaco.languages.FoldingRangeKind.Region,
      }));
    },
  });
}
