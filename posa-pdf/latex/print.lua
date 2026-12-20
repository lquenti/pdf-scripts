-- Maps the book's HTML structure to the LaTeX commands defined in book.tex.

local raw = function(s) return pandoc.RawBlock('latex', s) end
local tex = function(s) return pandoc.RawInline('latex', s) end

local function blocks_to_latex(blocks)
  return (pandoc.write(pandoc.Pandoc(blocks), 'latex'):gsub('%s+$', ''))
end
local function to_latex(inlines) return blocks_to_latex({ pandoc.Plain(inlines) }) end

local specials = {
  ['\\'] = '\\textbackslash{}', ['{'] = '\\{', ['}'] = '\\}', ['$'] = '\\$',
  ['&'] = '\\&', ['#'] = '\\#', ['%'] = '\\%', ['_'] = '\\_',
  ['^'] = '\\textasciicircum{}', ['~'] = '\\textasciitilde{}',
}
local function escape(s) return (s:gsub('[\\{}$&#%%_^~]', specials)) end

-- Long inline code may break after punctuation and inside CamelCase, but not
-- close to either end.
function Code(el)
  local s, out = el.text, {}
  for pos, cp in utf8.codes(s) do
    local c = utf8.char(cp)
    if #s > 16 and pos > 5 and pos < #s - 4 and s:sub(pos - 1, pos):match('%l%u') then
      table.insert(out, '\\allowbreak{}')
    end
    table.insert(out, specials[c] or c)
    if #s > 12 and pos > 3 and pos < #s - 3 and c:match('^[/_%-.:=&?,]$') then
      table.insert(out, '\\allowbreak{}')
    end
  end
  return tex('\\texttt{' .. table.concat(out) .. '}')
end

-- Column widths follow the content, so wide tables wrap instead of overflowing.
local LINE = 88 -- characters that fit on a line, roughly

local function cell_size(cell)
  local size, word = 0, 0
  local function add(text, factor)
    local n = (utf8.len(text) or #text) * factor
    size, word = size + n, math.max(word, n)
  end
  local function scan(inlines, factor)
    for _, i in ipairs(inlines) do
      if i.t == 'Str' then add(i.text, i.text:find('_') and factor * 1.3 or factor)
      elseif i.t == 'RawInline' then
        add(i.text:gsub('\\allowbreak{}', ''):gsub('\\texttt{(.*)}$', '%1'):gsub('\\', ''), 1.15)
      elseif i.t == 'Space' or i.t == 'SoftBreak' then size = size + 1
      elseif i.t == 'Link' then
        scan(i.content, factor)
        if i.target:sub(1, 1) == '#' then size = size + 9 end
      elseif i.content then scan(i.content, i.t == 'Strong' and 1.2 or factor) end
    end
  end
  local function blocks(list)
    for _, block in ipairs(list) do
      if block.t == 'BulletList' or block.t == 'OrderedList' then
        for _, item in ipairs(block.content) do
          size = size + 8
          blocks(item)
        end
      elseif block.content then scan(block.content, 1) end
    end
  end
  blocks(cell.contents)
  return size, word
end

function Table(tbl)
  local n = #tbl.colspecs
  local longest, word, rows = {}, {}, {}
  for i = 1, n do longest[i], word[i] = 1, 1 end
  local function scan(list)
    for _, row in ipairs(list) do
      local sizes, i = {}, 1
      for _, cell in ipairs(row.cells) do
        local len, w = cell_size(cell)
        -- Cells over several columns wrap within the width of the others.
        if cell.col_span == 1 then
          sizes[i] = len
          longest[i], word[i] = math.max(longest[i], len), math.max(word[i], w)
        end
        i = i + cell.col_span
      end
      table.insert(rows, sizes)
    end
  end
  scan(tbl.head.rows)
  for _, body in ipairs(tbl.bodies) do scan(body.body) end

  local total = 0
  for i = 1, n do total = total + longest[i] + 2 end
  local lines = #rows
  if total > LINE then
    -- Every column gets its longest word; the rest goes where text still wraps.
    local width, free = {}, LINE
    for i = 1, n do
      width[i] = word[i] + 3
      free = free - width[i]
    end
    -- Even the longest words do not fit next to each other.
    if free < 0 then tbl.attributes.dense = 'yes' end
    local want = 0
    for i = 1, n do want = want + math.max(0, longest[i] + 3 - width[i]) end
    local sum = 0
    for i = 1, n do
      if free > 0 then
        width[i] = width[i] + free * math.max(0, longest[i] + 3 - width[i]) / want
      end
      sum = sum + width[i]
    end
    lines = 0
    for _, sizes in ipairs(rows) do
      local height = 1
      for i, size in pairs(sizes) do
        height = math.max(height, math.ceil(size * 1.1 / (width[i] / sum * LINE - 2)))
      end
      lines = lines + height
    end
    for i = 1, n do tbl.colspecs[i] = { tbl.colspecs[i][1], width[i] / sum } end
  end
  tbl.attributes.lines = tostring(lines)
  -- Names like this_one break after the underscore; a hyphen would be wrong.
  return tbl:walk({ Str = function(el)
    if not el.text:find('_') then return nil end
    local out = {}
    for part in el.text:gmatch('[^_]*_*') do
      if part ~= '' then table.insert(out, '\\mbox{' .. escape(part) .. '}') end
    end
    return tex(table.concat(out, '\\allowbreak{}'))
  end })
end

-- External links get a footnote with the URL, once per section. Inside footnotes
-- and captions, where a footnote is impossible, the URL follows the text.
local seen = {}
local LONGEST_URL = 160 -- longer ones print shortened, but still link to the full address

local function url(target)
  local function quoted(s) return (s:gsub('([%%#])', '\\%1')) end
  if #target <= LONGEST_URL then return tex('\\url{' .. quoted(target) .. '}') end
  return tex('\\href{' .. quoted(target) .. '}{\\nolinkurl{' .. quoted(target:sub(1, LONGEST_URL)) .. '}\\ldots}')
end

local function link_with(after)
  return function(el)
    if el.target:sub(1, 1) == '#' and el.attributes.page == 'no' then
      return tex('\\hyperref[' .. el.target:sub(2) .. ']{' .. to_latex(el.content) .. '}')
    elseif el.target:sub(1, 1) == '#' then
      return tex('\\xref{' .. el.target:sub(2) .. '}{' .. to_latex(el.content) .. '}')
    end
    local function bare(s) return (s:lower():gsub('^https?://', ''):gsub('/$', '')) end
    if bare(pandoc.utils.stringify(el.content)) == bare(el.target) then return url(el.target) end
    return after(el)
  end
end

local link = link_with(function(el)
  if seen[el.target] then return el end
  seen[el.target] = true
  return { el, pandoc.Note({ pandoc.Plain({ url(el.target) }) }) }
end)
local link_inline = link_with(function(el)
  return { el, pandoc.Str(' ('), url(el.target), pandoc.Str(')') }
end)
local link_plain = link_with(function(el) return el end)

-- Punctuation after a link goes with it, so that its footnote mark can follow.
local closing = { ['.'] = true, [','] = true, [';'] = true, [':'] = true, ['!'] = true,
  ['?'] = true, [')'] = true, ['”'] = true, ['’'] = true, ['…'] = true }

local function move_punctuation(inlines)
  for i, el in ipairs(inlines) do
    local after = inlines[i + 1]
    if el.t == 'Link' and after and after.t == 'Str' then
      local size = 0
      for _, cp in utf8.codes(after.text) do
        local c = utf8.char(cp)
        if not closing[c] then break end
        size = size + #c
      end
      el.attributes.punctuation = after.text:sub(1, size)
      after.text = after.text:sub(size + 1)
    end
  end
  return inlines
end

local function with_punctuation(handler)
  return function(el)
    local punctuation = el.attributes.punctuation or ''
    el.attributes.punctuation = nil
    local out = handler(el)
    if out.t or not out[1] then out = { out } end
    table.insert(out, 2, pandoc.Str(punctuation))
    return out, false
  end
end

-- Footnotes are collected first and go where the text refers to them.
local notes = {}
local convert, inline, first_chapter

local function footnote(id)
  local blocks = assert(notes[id], 'print.lua: no footnote ' .. id)
  return '\\footnote{' .. blocks_to_latex(convert(blocks, true)) .. '}'
end

-- Blocks up to this many lines stay on one page. Longer ones may break, but
-- not close to either end, and rather after an empty line than elsewhere.
local UNBROKEN, EDGE = 20, 4

-- Characters that fit on a line, by font size. Longer lines wrap.
local SIZES = { { 88, '\\small' }, { 98, '\\footnotesize' }, { math.huge, '\\scriptsize' } }

-- Marks that the HTML step puts around keywords and comments.
local KEYWORD, COMMENT, END = '\u{E001}', '\u{E002}', '\u{E003}'
local marks = { [KEYWORD] = '\\textbf{', [COMMENT] = '\\textit{', [END] = '}' }

local function code_block(el)
  local lines, longest = {}, 0
  for line in (el.text .. '\n'):gmatch('(.-)\n') do
    longest = math.max(longest, utf8.len((line:gsub('\u{E001}', ''):gsub('\u{E002}', ''):gsub('\u{E003}', ''))))
    local out = {}
    -- Very long words may break anywhere.
    for space, word in line:gmatch('( *)([^ ]*)') do
      table.insert(out, ('\\ '):rep(#space))
      local after = #word > 60 and '\\allowbreak{}' or ''
      for _, cp in utf8.codes(word) do
        local c = utf8.char(cp)
        table.insert(out, marks[c] or (c == '-' and '-{}' or specials[c] or c) .. after)
      end
    end
    table.insert(lines, '\\codeline{' .. table.concat(out) .. '}')
  end
  local out = { '\\begin{codeblock}' }
  for _, size in ipairs(SIZES) do
    if longest <= size[1] then table.insert(out, size[2]) break end
  end
  table.insert(out, '\\codetop')
  for i, line in ipairs(lines) do
    table.insert(out, line)
    if i < #lines then
      local fixed = #lines <= UNBROKEN or i < EDGE or i > #lines - EDGE
      if fixed then table.insert(out, '\\nobreak')
      elseif line ~= '\\codeline{}' then table.insert(out, '\\penalty200') end
    end
  end
  table.insert(out, '\\codebottom\n\\end{codeblock}')
  return raw(table.concat(out, '\n'))
end

local in_chapter = false

local function heading(el)
  local anchors = ''
  local content = el.content:walk({ Span = function(span)
    if span.classes[1] == 'anchor' then
      anchors = anchors .. '\\label{' .. span.identifier .. '}'
      return {}
    end
  end })
  local text = to_latex(convert({ pandoc.Plain(content) }, true)[1].content)
  if el.identifier ~= '' then anchors = '\\label{' .. el.identifier .. '}' .. anchors end
  if el.level == 1 then
    in_chapter = el.classes[1] == 'chapter'
    local command = el.classes[1] == 'chapter' and 'chapter' or 'unnumberedchapter'
    local start = command == 'chapter' and el.identifier == first_chapter and '\\mainmatter' or ''
    local authors = el.attributes.authors
    authors = authors ~= '' and authors and '\\chapterauthor{' .. to_latex({ pandoc.Str(authors) }) .. '}' or ''
    return raw(start .. '\\' .. command .. '{' .. text .. '}' .. anchors .. authors)
  end
  local name = ({ [2] = 'section', [3] = 'subsection', [4] = 'subsubsection' })[el.level]
  assert(name, 'print.lua: unknown heading: ' .. text)
  if el.level == 2 and in_chapter then return raw('\\section{' .. text .. '}' .. anchors) end
  if anchors ~= '' then anchors = '\\phantomsection' .. anchors end
  return raw('\\' .. name .. '*{' .. text .. '}' .. anchors)
end

-- Images keep their size on the website, where 96 pixels are an inch.
local function image(el)
  local width = tonumber(el.attributes.pixels) * 0.2646
  return tex(('\\figureimage{%.1fmm}{%s}'):format(width, el.src))
end

local function block(div)
  local class = div.classes[1]
  if class == 'contents' then return raw('\\tableofcontents'), false
  elseif class == 'figure' then
    local out = pandoc.Blocks({ raw('\\begin{bookfigure}') })
    for i, b in ipairs(div.content) do
      if i > 1 then out:insert(raw('\\nobreak\\vskip 6pt')) end
      if b.t == 'Para' or b.t == 'Plain' then
        local images, count = pandoc.Inlines({}), 0
        b:walk({ Image = function(el)
          if count > 0 then images:insert(tex('\\hfill ')) end
          count = count + 1
          images:insert(image(el))
        end, Span = function(span) if span.classes[1] == 'anchor' then images:insert((inline(span))) end end })
        out:insert(raw('\\figureimages{' .. to_latex(images) .. '}'))
      elseif b.t == 'Div' and b.classes[1] == 'caption' then
        local text = convert(b.content, false)
        out:insert(raw('\\figurecaption{' .. blocks_to_latex(text) .. '}'))
      else out:extend(convert({ b }, false)) end
    end
    out:insert(raw('\\end{bookfigure}'))
    return out, false
  end
  error('print.lua: unknown block class: ' .. tostring(class))
end

function inline(span)
  local class = span.classes[1]
  if class == 'noteref' then
    return tex(footnote(span.attributes.note)), false
  elseif class == 'anchor' then return tex('\\phantomsection\\label{' .. span.identifier .. '}'), false
  elseif class == 'formula' then
    return pandoc.Math('InlineMath', pandoc.utils.stringify(span.content)), false
  elseif class == 'display' then
    return tex('\\displayformula{' .. span.attributes.tex .. '}'), false
  end
  error('print.lua: unknown span class: ' .. tostring(class))
end

-- Height of a table in lines, also inside a figure. Long tables may break, but
-- need room for their first rows.
local function table_height(b)
  local lines
  if b.t == 'Table' then lines = tonumber(b.attributes.lines)
  elseif b.t == 'Div' and b.classes[1] == 'figure' then
    b:walk({ Table = function(t) lines = tonumber(t.attributes.lines) + 3 end })
  end
  if not lines then return nil end
  lines = math.ceil(lines * 1.2) + 2
  return lines <= 36 and lines or 10
end

-- The text that leads to code, a figure or a table stays on the same page.
local function keep_with_next(blocks)
  local out = pandoc.Blocks({})
  local reserved
  for i, b in ipairs(blocks) do
    local after = blocks[i + 1]
    local height = not reserved and table_height(b)
    reserved = false
    if b.t == 'Para' and after and table_height(after) then
      local lead = math.ceil(#pandoc.utils.stringify(b) / 90)
      if lead <= 5 then
        height = table_height(after) + lead
        reserved = true
      end
    end
    if height then out:insert(raw('\\Needspace{' .. height .. '\\baselineskip}')) end
    if b.t == 'Table' and b.attributes.dense then
      out:insert(raw('\\begingroup\\footnotesize'))
      out:insert(b)
      out:insert(raw('\\endgroup'))
    else out:insert(b) end
    if b.t == 'Para' and after and (after.t == 'Table' or after.t == 'Div' or after.t == 'CodeBlock') then
      out:insert(raw('\\nobreak'))
    end
  end
  return out
end

function convert(blocks, in_note)
  return pandoc.Blocks(blocks):walk({
    traverse = 'topdown',
    Blocks = keep_with_next,
    Inlines = not in_note and move_punctuation or nil,
    Header = function(el)
      if el.level <= 2 then seen = {} end
      return heading(el), false
    end,
    Div = block,
    CodeBlock = code_block,
    Span = inline,
    Str = function(el)
      -- Straight quotes are only left in code; the font would make them curly.
      if el.text:find('["\']') then
        return tex((escape(el.text):gsub('["\']', { ['"'] = '\\straight{34}', ["'"] = '\\straight{39}' })))
      end
      -- A slash between two names in code, or an address that is no link.
      if el.text == '/' or el.text:find('://', 1, true) then
        return tex((escape(el.text):gsub('[/.?&=_%-]', '%0\\allowbreak{}')))
      end
    end,
    Link = in_note and link_inline or with_punctuation(link),
  })
end

function Pandoc(doc)
  local body = pandoc.Blocks({})
  for _, b in ipairs(doc.blocks) do
    if b.t == 'Div' and b.classes[1] == 'note' then notes[b.identifier] = b.content
    else
      if b.t == 'Header' and b.classes[1] == 'chapter' then first_chapter = first_chapter or b.identifier end
      body:insert(b)
    end
  end
  doc.blocks = convert(body, false)
  return doc
end

return { { Code = Code }, { Table = Table }, { Pandoc = Pandoc } }
