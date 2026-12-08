import time

from kb_mcp.indexer.extract import MAX_TEXT_LENGTH, MAX_TITLE_LENGTH, extract_document


def test_renders_headings_paragraphs_lists_tables_and_code_as_markdown() -> None:
    html = """<main>
      <h1 id="top">Guide <a class="kb-anchor" href="#top">#</a></h1>
      <p>Intro with <strong>bold</strong> and <code>inline()</code> text.</p>
      <h2 id="list">List</h2>
      <ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul>
      <ol><li>first</li><li>second</li></ol>
      <table><thead><tr><th>Key</th><th>Value</th></tr></thead><tbody><tr><td>a</td><td>1</td></tr></tbody></table>
      <pre><code class="language-py">def f():\n    return 1</code></pre>
      <pre class="mermaid">flowchart LR\n  a --> b</pre>
    </main>"""

    document = extract_document(html)

    assert document.text == (
        "# Guide\n\n"
        "Intro with bold and `inline()` text.\n\n"
        "## List\n\n"
        "- one\n- two\n  - nested\n\n"
        "1. first\n2. second\n\n"
        "| Key | Value |\n| --- | --- |\n| a | 1 |\n\n"
        "```py\ndef f():\n    return 1\n```\n\n"
        "```mermaid\nflowchart LR\n  a --> b\n```"
    )


def test_sections_are_code_point_offsets_running_to_the_next_heading() -> None:
    document = extract_document("<main><h1 id='a'>Ünïcode 🚀</h1><p>Body.</p><h2 id='b'>Next</h2><p>More.</p></main>")

    first, second = document.sections
    assert (first.heading, first.anchor, first.level) == ("Ünïcode 🚀", "a", 1)
    assert document.text[first.start : first.end] == "# Ünïcode 🚀\n\nBody.\n\n"
    assert document.text[second.start : second.end] == "## Next\n\nMore."


def test_unsafe_anchor_ids_are_not_offered_as_fragments() -> None:
    document = extract_document('<main><h2 id="x&quot;onload">Heading</h2></main>')

    assert document.sections[0].anchor is None


def test_drops_scripts_navigation_hidden_content_and_the_knowledge_base_masthead() -> None:
    html = """<body>
      <div class="kb-shell"><a>Knowledge base</a></div>
      <nav>Menu</nav><script>alert(1)</script><style>p{}</style>
      <header>Site header</header>
      <p hidden>hidden</p><p aria-hidden="true">aria</p><div class="toc">toc</div>
      <p>Visible text.</p>
      <footer>Footer</footer>
    </body>"""

    assert extract_document(html).text == "Visible text."


def test_a_header_inside_the_content_keeps_the_page_heading() -> None:
    html = """<html><head><title>Intro | Site</title></head><body>
      <header>Site banner</header>
      <main><article>
        <header><h1 id="intro">Introduction</h1></header><p>Body.</p><footer>Updated today</footer>
      </article></main>
    </body></html>"""

    document = extract_document(html)

    assert document.title == "Introduction"
    assert document.text == "# Introduction\n\nBody.\n\nUpdated today"
    assert document.sections[0].anchor == "intro"


def test_an_aside_inside_the_content_is_indexed_and_a_page_sidebar_is_not() -> None:
    callout = '<p>Deploy with care.</p><aside class="starlight-aside"><p>Never run this in production.</p></aside>'

    in_a_section = extract_document(f"<body><aside>Sidebar links</aside><section>{callout}</section></body>")
    in_a_main_role = extract_document(f'<body><div role="main">{callout}</div></body>')

    assert in_a_section.text == in_a_main_role.text == "Deploy with care.\n\nNever run this in production."


def test_drops_navigation_landmarks_and_content_hidden_by_an_inline_style() -> None:
    html = """<main>
      <div role="navigation">Menu</div>
      <p style="display: none">gone</p><p style="color:red; VISIBILITY:hidden !important">invisible</p>
      <p style="display:block">Visible text.</p>
    </main>"""

    assert extract_document(html).text == "Visible text."


def test_a_table_is_valid_markdown_even_when_a_cell_holds_a_pipe() -> None:
    html = "<main><table><tr><td>Flag</td><td>Values</td></tr><tr><td>mode</td><td>a | b</td></tr></table></main>"

    assert extract_document(html).text == "| Flag | Values |\n| --- | --- |\n| mode | a \\| b |"


def test_a_blockquote_is_quoted_and_a_heading_inside_it_keeps_its_section() -> None:
    html = """<main>
      <p>Before.</p>
      <blockquote><p>Quoted.</p><blockquote><p>Nested.</p></blockquote><h3 id="q">Note</h3><p>Tail.</p></blockquote>
      <h2 id="after">After</h2><p>End.</p>
    </main>"""

    document = extract_document(html)

    assert document.text == ("Before.\n\n> Quoted.\n>\n> > Nested.\n>\n> ### Note\n>\n> Tail.\n\n## After\n\nEnd.")
    note, after = document.sections
    assert document.text[note.start : note.end] == "> ### Note\n>\n> Tail.\n\n"
    assert document.text[after.start : after.end] == "## After\n\nEnd."


def test_strips_control_zero_width_and_bidi_override_characters() -> None:
    document = extract_document("<main><p>a\u202eb\u200bc\x07d</p></main>")

    assert document.text == "abcd"


def test_title_prefers_the_manifest_then_the_first_h1_then_the_title_element() -> None:
    html = (
        "<html><head><title>Title element</title></head>"
        "<body><main><h1>Heading <a class='headerlink'>¶</a></h1></main></body></html>"
    )

    assert extract_document(html, page_title="From manifest").title == "From manifest"
    assert extract_document(html).title == "Heading"
    assert extract_document("<title>Title element</title><p>x</p>").title == "Title element"
    assert extract_document("<p>x</p>", fallback_title="App").title == "App"


def test_description_is_the_first_paragraph_long_enough_to_describe_the_page() -> None:
    html = "<main><p>Short.</p><p>This paragraph is comfortably long enough to describe the page.</p></main>"

    assert extract_document(html).description == "This paragraph is comfortably long enough to describe the page."


def test_text_is_truncated_at_the_limit_and_says_so() -> None:
    document = extract_document(f"<main><h1>Big</h1><p>{'word ' * (MAX_TEXT_LENGTH // 4)}</p></main>")

    assert len(document.text) == MAX_TEXT_LENGTH
    assert document.truncated
    assert document.sections[0].end == MAX_TEXT_LENGTH


def test_malformed_html_is_read_the_way_a_browser_reads_it() -> None:
    document = extract_document("<main><p>one<p>two<li>three</main>")

    assert document.text == "one\n\ntwo\n\nthree"


def test_a_page_without_text_extracts_nothing() -> None:
    document = extract_document("<main><img src='x.png'><script>x()</script></main>")

    assert (document.text, document.sections) == ("", ())


def test_deeply_nested_markup_is_read_as_text() -> None:
    blocks = "<div>" * 2_000 + "deep block" + "</div>" * 2_000
    spans = "<p>" + "<span>" * 2_000 + "deep inline" + "</span>" * 2_000 + "</p>"

    document = extract_document(f"<main><h1>Nested</h1>{blocks}{spans}</main>")

    assert "deep block" in document.text
    assert "deep inline" in document.text


def test_a_page_far_past_the_text_limit_is_cut_quickly() -> None:
    paragraphs = "".join(f"<p>Paragraph {i} {'word ' * 40}</p>" for i in range(20_000))

    started = time.perf_counter()
    document = extract_document(f"<main><h1>Huge</h1>{paragraphs}</main>")

    assert document.truncated
    assert len(document.text) == MAX_TEXT_LENGTH
    assert time.perf_counter() - started < 5


def test_deeply_nested_markup_still_drops_hidden_subtrees() -> None:
    nested = "<div>" * 2_000 + "<script>secret()</script><nav>menu</nav><p hidden>gone</p>kept" + "</div>" * 2_000

    document = extract_document(f"<main><h1>Nested</h1>{nested}</main>")

    assert "kept" in document.text
    assert not {"secret", "menu", "gone"} & set(document.text.split())


def test_checkbox_state_and_web_links_survive_extraction() -> None:
    html = """<main><h1>Plan</h1>
      <ul><li><input type="checkbox" checked> Published</li><li><input type="checkbox"> Load-tested</li></ul>
      <p>See <a href="https://example.com/handbook">the handbook</a>, <a href="javascript:alert(1)">trap</a>
      and <a href="/relative">local</a>.</p></main>"""

    text = extract_document(html).text

    assert "- [x] Published\n- [ ] Load-tested" in text
    assert "[the handbook](https://example.com/handbook)" in text
    assert "javascript" not in text
    assert "trap" in text
    assert "(/relative)" not in text


def test_nested_table_text_is_not_duplicated_and_hidden_row_groups_are_skipped() -> None:
    html = """<main><h1>T</h1><table>
      <tr><td>outer<table><tr><td>inner</td></tr></table></td></tr>
      <tbody hidden><tr><td>secret</td></tr></tbody></table></main>"""

    text = extract_document(html).text

    assert text.count("inner") == 1
    assert "secret" not in text


def test_a_heading_is_bounded_in_the_section_metadata() -> None:
    document = extract_document(f"<main><h1>{'h' * 5_000}</h1><p>body</p></main>")

    assert len(document.sections[0].heading) == MAX_TITLE_LENGTH
