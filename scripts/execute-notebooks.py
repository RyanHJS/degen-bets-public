#!/usr/bin/env python3
"""Execute all notebooks and export their previews without editing notebook inputs."""
from pathlib import Path

import nbformat
from nbclient import NotebookClient
from nbconvert import HTMLExporter

board = Path(__file__).resolve().parents[1] / "board"
for path in sorted(board.glob("*/*.ipynb")):
    notebook = nbformat.read(path, as_version=4)
    NotebookClient(notebook, timeout=120, kernel_name="python3").execute(cwd=str(path.parent))
    preview, _ = HTMLExporter(template_name="lab").from_notebook_node(notebook)
    path.with_suffix(".html").write_text(preview)
    print(path.relative_to(board), "executed")
