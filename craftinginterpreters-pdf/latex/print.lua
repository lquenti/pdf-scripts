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

-- Long inline code may break after punctuation, but not close to either end.
function Code(el)
  local s, out = el.text, {}
  for pos, cp in utf8.codes(s) do
    local c = utf8.char(cp)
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
      if i.t == 'Str' then add(i.text, factor)
      elseif i.t == 'RawInline' then
        add(i.text:gsub('\\allowbreak{}', ''):gsub('\\texttt{(.*)}$', '%1'):gsub('\\', ''), 1.15)
      elseif i.t == 'Space' or i.t == 'SoftBreak' then size = size + 1
      elseif i.t == 'Link' then
        scan(i.content, factor)
        if i.target:sub(1, 1) == '#' then size = size + 9 end
      elseif i.content then scan(i.content, i.t == 'Strong' and 1.2 or factor) end
    end
  end
  for _, block in ipairs(cell.contents) do
    if block.content then scan(block.content, 1) end
  end
  return size, word
end

function Table(tbl)
  local n = #tbl.colspecs
  local longest, word, rows = {}, {}, {}
  for i = 1, n do longest[i], word[i] = 1, 1 end
  local function scan(list)
    for _, row in ipairs(list) do
      local sizes = {}
      for i, cell in ipairs(row.cells) do
        local len, w = cell_size(cell)
        sizes[i] = len
        longest[i], word[i] = math.max(longest[i], len), math.max(word[i], w)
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
      for i, size in ipairs(sizes) do
        height = math.max(height, math.ceil(size * 1.1 / (width[i] / sum * LINE - 2)))
      end
      lines = lines + height
    end
    for i = 1, n do tbl.colspecs[i] = { tbl.colspecs[i][1], width[i] / sum } end
  end
  tbl.attributes.lines = tostring(lines)
  return tbl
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
    if el.target:sub(1, 1) == '#' then
      return tex('\\xref{' .. el.target:sub(2) .. '}{' .. to_latex(el.content) .. '}')
    end
    local function bare(s) return (s:gsub('^https?://', ''):gsub('/$', '')) end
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

-- Asides are collected first and become footnotes where the text refers to them.
local asides = {}
local convert

local function footnote(id)
  local blocks = assert(asides[id], 'print.lua: no aside ' .. id)
  return '\\footnote{\\normalcolor ' .. blocks_to_latex(convert(blocks, true)) .. '}'
end

-- Lines of code. The private-use characters are set in src/highlight.ts.
local KEYWORD, COMMENT, COMMA, END, NOTE =
  '\u{E001}', '\u{E002}', '\u{E003}', '\u{E004}', '\u{E005}'
local opening = { [KEYWORD] = '\\textbf{', [COMMENT] = '\\textit{',
  [COMMA] = '\\insertedcomma{' }

local function code_line(line, command)
  local out, note = {}, nil
  for _, cp in utf8.codes(line) do
    local c = utf8.char(cp)
    if note then
      if c == END then
        table.insert(out, footnote(table.concat(note)))
        note = nil
      else table.insert(note, c) end
    elseif c == NOTE then note = {}
    elseif opening[c] then table.insert(out, opening[c])
    elseif c == END then table.insert(out, '}')
    elseif c == ' ' then table.insert(out, '\\ ')
    elseif c == '-' then table.insert(out, '-{}')
    else table.insert(out, specials[c] or c) end
  end
  return '\\' .. command .. '{' .. table.concat(out) .. '}'
end

-- Blocks up to this many lines stay on one page. Longer ones may break, but
-- not close to either end, and rather after an empty line than elsewhere.
local UNBROKEN, EDGE = 20, 4

local function code_block(div)
  local out, lines = { '\\begin{codeblock}' }, {}
  for _, b in ipairs(div.content) do
    if b.t == 'CodeBlock' then
      local command = b.classes[1] == 'context' and 'contextline' or 'codeline'
      for line in (b.text .. '\n'):gmatch('(.-)\n') do
        table.insert(lines, code_line(line, command))
      end
    else
      table.insert(out, '\\codelabel{' .. to_latex(b.content) .. '}')
    end
  end
  table.insert(out, '\\codetop')
  for i, line in ipairs(lines) do
    table.insert(out, line)
    if i < #lines then
      local fixed = #lines <= UNBROKEN or i < EDGE or i > #lines - EDGE
      if fixed then table.insert(out, '\\nobreak')
      elseif not line:match('line{}$') then table.insert(out, '\\penalty200') end
    end
  end
  table.insert(out, '\\codebottom\n\\end{codeblock}')
  return raw(table.concat(out, '\n'))
end

local function heading(el)
  local class, text = el.classes[1], to_latex(el.content)
  local command
  if el.level == 1 then
    command = ({ front = 'unnumberedchapter', chapter = 'chapter', appendix = 'appendixchapter',
      part = el.classes[2] and 'unnumberedpart' or 'bookpart' })[class]
  elseif class then
    command = ({ challenges = 'challenges', ['design-note'] = 'designnote' })[class]
  else
    command = ({ [2] = 'section', [3] = 'subsection' })[el.level]
  end
  assert(command, 'print.lua: unknown heading: ' .. text)
  local start = command == 'unnumberedpart' and '\\startappendices' or ''
  return raw(start .. '\\' .. command .. '{' .. text .. '}\\label{' .. el.identifier .. '}')
end

local function image(el)
  local width = el.attributes['data-width']
  if width == 'symbol' then return tex('\\symbolimage{' .. el.src .. '}') end
  return tex('\\drawing{' .. width .. '}{' .. el.src .. '}')
end

local function block(div)
  local class = div.classes[1]
  if class == 'code' then return code_block(div), false
  elseif class == 'contents' then return raw('\\tableofcontents\n\\mainmatter'), false
  elseif class == 'figure' then return pandoc.Plain({ image(div.content[1].content[1]) }), false
  elseif class == 'dedication' then
    local out = pandoc.Blocks({ raw('\\begin{center}') })
    out:extend(div.content)
    out:insert(raw('\\end{center}'))
    return out
  end
  error('print.lua: unknown block class: ' .. tostring(class))
end

local function inline(span)
  local class = span.classes[1]
  if class == 'noteref' then return tex(footnote(span.attributes.note)), false
  elseif class == 'cite' then
    return { tex('\\par\\noindent\\hspace*{\\fill}'), table.unpack(span.content) }
  end
  error('print.lua: unknown span class: ' .. tostring(class))
end

-- The text that leads to code, a drawing or a table stays on the same page.
local function keep_with_next(blocks)
  local out = pandoc.Blocks({})
  for i, b in ipairs(blocks) do
    local after = blocks[i + 1]
    out:insert(b)
    if b.t == 'Para' and after and (after.t == 'Table' or after.t == 'Div') then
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
    Span = inline,
    Link = in_note and link_inline or with_punctuation(link),
    Image = image,
    -- The source has capitals in small caps, which LaTeX would print at full size.
    SmallCaps = function(el)
      return el:walk({ Str = function(s) return pandoc.Str(s.text:lower()) end }), false
    end,
  })
end

function Pandoc(doc)
  local body = pandoc.Blocks({})
  for _, b in ipairs(doc.blocks) do
    if b.t == 'Div' and b.classes[1] == 'aside' then asides[b.identifier] = b.content
    else body:insert(b) end
  end
  doc.blocks = convert(body, false)
  return doc
end

return { { Code = Code }, { Table = Table }, { Pandoc = Pandoc } }
