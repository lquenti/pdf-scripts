-- Maps the book's HTML structure to the LaTeX commands defined in book.tex.

local raw = function(s) return pandoc.RawBlock('latex', s) end
local tex = function(s) return pandoc.RawInline('latex', s) end

local function to_latex(inlines)
  return (pandoc.write(pandoc.Pandoc({ pandoc.Plain(inlines) }), 'latex'):gsub('%s+$', ''))
end

local function wrap(env, blocks)
  local out = pandoc.Blocks({ raw('\\begin{' .. env .. '}') })
  out:extend(blocks)
  out:insert(raw('\\end{' .. env .. '}'))
  return out
end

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

local function footnote(el)
  if el.classes[1] == 'footnote' then
    return pandoc.Note({ pandoc.Plain(el.content) }):walk({ Link = link_inline })
  elseif el.classes[1] == 'underline' then
    return tex('\\underline{' .. to_latex(el.content) .. '}')
  end
  error('print.lua: unknown span class: ' .. tostring(el.classes[1]))
end

-- Curly quotes for prose. Pandoc's "smart" option would also change inline code.
function Inlines(inlines)
  local after_space = true
  for _, el in ipairs(inlines) do
    if el.t == 'Str' then
      local out = {}
      for _, cp in utf8.codes(el.text) do
        local c = utf8.char(cp)
        if c == '"' then table.insert(out, after_space and '“' or '”')
        elseif c == "'" then table.insert(out, after_space and '‘' or '’')
        else table.insert(out, c) end
        after_space = c:match('^[%(%[/"\']$') ~= nil and (c ~= '"' and c ~= "'" or after_space)
          or c == '—'
      end
      el.text = table.concat(out)
    else
      after_space = el.t == 'Space' or el.t == 'SoftBreak' or el.t == 'LineBreak'
    end
  end
  return inlines
end

local function load_figure(src)
  return (src:match('%.pdf$') and '\\loadvectorfigure{' or '\\loadfigure{') .. src .. '}'
end

local blocks = {}

function blocks.Div(div)
  local class = div.classes[1]
  if class == 'table' then return nil end
  if class == 'rawpre' then
    local lines = {}
    for _, b in ipairs(div.content) do table.insert(lines, to_latex(b.content)) end
    return raw('\\begin{rawpre}\n' .. table.concat(lines, '\\par\n') .. '\n\\end{rawpre}')
  elseif class == 'figure' then
    local src, caption = nil, ''
    div:walk({ Image = function(img) src = img.src end })
    for _, b in ipairs(div.content) do
      if b.t == 'Div' and b.classes[1] == 'caption' then
        caption = to_latex(pandoc.utils.blocks_to_inlines(b.content))
      end
    end
    return raw(load_figure(src) .. '\\bookfigure{' .. caption .. '}')
  elseif class == 'caption' then return nil
  end
  error('print.lua: unknown block class: ' .. tostring(class))
end

function blocks.CodeBlock(el)
  local lang = el.classes[1]
  if lang == 'center' then
    return raw('\\begin{center}\n\\begin{centercode}\n' .. el.text .. '\n\\end{centercode}\n\\end{center}')
  elseif not lang or lang == 'text' then
    return raw('\\begin{Shaded}\n\\begin{plaincode}\n' .. el.text .. '\n\\end{plaincode}\n\\end{Shaded}')
  end
end

-- Room for a code block or table in text lines. Short ones are not split, long
-- ones need at least their first few lines on the page.
local function block_height(b)
  if b.t == 'CodeBlock' then
    local _, breaks = b.text:gsub('\n', '')
    local lines = math.ceil((breaks + 1) * 0.9) + 2
    return lines <= 18 and lines or 8
  elseif b.t == 'Div' and b.classes[1] == 'table' then
    local lines = math.ceil(tonumber(b.content[1].attributes.lines) * 1.2) + 2
    return lines <= 30 and lines or 8
  elseif b.t == 'Div' and b.classes[1] == 'figure' then
    return 3 -- the caption; the image is measured by LaTeX
  end
end

-- Headings and a short introduction stay with the code or table they lead to.
-- Returns the space to reserve if such a group starts at block i.
local function space_needed(all, i)
  local function leads(b)
    if not b then return nil end
    if b.t == 'Para' then
      local length = #pandoc.utils.stringify(b.content)
      if length < 280 then return math.ceil(length / 90) end
    end
  end
  -- Only the first block of a group reserves space.
  local before = all[i - 1]
  if before and before.t == 'Header' and before.level > 1 then return nil end
  local k, height = i, 0
  while all[k] and all[k].t == 'Header' and all[k].level > 1 do
    height, k = height + 3, k + 1
  end
  if not (all[k] and block_height(all[k])) and leads(all[k]) then
    height, k = height + leads(all[k]), k + 1
  end
  if k == i and leads(before) then return nil end
  local last = all[k] and block_height(all[k])
  if not last then return nil end
  local figure
  if all[k].t == 'Div' then all[k]:walk({ Image = function(img) figure = img.src end }) end
  return height + last, figure
end

-- A paragraph that goes on with the sentence before a formula or code block.
local function continues(before, b)
  if not before or b.t ~= 'Para' or b.content[1].t ~= 'Str' then return false end
  local last = before.content and before.content[#before.content]
  local interrupted = before.t == 'CodeBlock'
    or before.t == 'Para' and last.t == 'Math' and last.mathtype == 'DisplayMath'
  return interrupted and b.content[1].text:match('^%l') ~= nil
end

function Pandoc(doc)
  local out = pandoc.Blocks({})
  for i, b in ipairs(doc.blocks) do
    if b.t == 'Header' and b.level <= 2 then seen = {} end
    local need, figure = space_needed(doc.blocks, i)
    if need then
      local image = ''
      if figure then
        out:insert(raw(load_figure(figure)))
        image = '+\\ht\\figurebox'
      end
      out:insert(raw('\\Needspace{\\dimexpr' .. need .. '\\baselineskip' .. image .. '\\relax}'))
    end
    if continues(doc.blocks[i - 1], b) then b.content:insert(1, tex('\\noindent ')) end
    local handler = link
    if b.t == 'Header' then handler = link_plain
    elseif b.t == 'Div' and b.classes[1] == 'figure' then handler = link_inline end
    -- Footnotes first: their links must not get footnotes of their own.
    out:insert(b:walk({ Span = footnote }):walk({ traverse = 'topdown', Link = handler,
      Note = function(note) return note, false end }))
  end
  doc.blocks = out:walk(blocks)
  return doc
end

return { { Inlines = Inlines }, { Code = Code }, { Table = Table }, { Pandoc = Pandoc } }
