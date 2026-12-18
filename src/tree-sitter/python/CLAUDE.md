# Python tree-sitter facts

This module resolves Python scopes, imports, and calls from captured source files and their syntax trees. It follows Python module and lexical scope rules without reading disk or executing analyzed code.

`types.ts` defines the extracted syntax records and the import-resolution types shared by the Python collector and resolver.

The resolver flow is `extract -> imports -> calls`.
