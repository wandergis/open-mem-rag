import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from markdown import html_tables_to_markdown


class MarkdownTableTests(unittest.TestCase):
    def test_converts_table_to_pipe_table(self):
        source = (
            "<p>价格</p><table><tr><th>版本</th><th>价格</th></tr>"
            "<tr><td>标准版</td><td>199 元</td></tr></table>"
        )
        result = html_tables_to_markdown(source)
        self.assertIn("| 版本 | 价格 |", result)
        self.assertIn("| --- | --- |", result)
        self.assertIn("| 标准版 | 199 元 |", result)
        self.assertNotIn("<table", result)

    def test_keeps_plain_markdown(self):
        source = "# 标题\n\n公式 $$E=mc^2$$"
        self.assertEqual(html_tables_to_markdown(source), source)

    def test_escapes_pipes_in_cells(self):
        result = html_tables_to_markdown("<table><tr><td>a|b</td></tr></table>")
        self.assertIn(r"a\|b", result)


if __name__ == "__main__":
    unittest.main()