" Neovim 0.11+ commands. Capture the selection before starting the review dialog.
let s:adapter = expand('<sfile>:p:h') . '/editor.py'

function! OrsusSelectedText() abort
  return join(getregion(getpos("'<"), getpos("'>"), {'type': visualmode(), 'exclusive': &selection ==# 'exclusive'}), "\n")
endfunction

function! s:output(job, data, event) abort
  if a:data ==# [''] || empty(a:data)
    return
  endif
  botright new
  setlocal buftype=nofile bufhidden=wipe noswapfile
  call setline(1, a:data)
  setlocal nomodified nomodifiable
endfunction

function! s:ask(text) abort
  let argv = [get(g:, 'orsus_python', 'python3'), '-I', s:adapter, '--neovim', '--cli', get(g:, 'orsus_executable', 'orsus')]
  let job = jobstart(argv, {'stdout_buffered': v:true, 'stderr_buffered': v:true,
        \ 'on_stdout': function('s:output'), 'on_stderr': function('s:output')})
  if job <= 0
    echoerr 'Orsus: unable to launch the Python editor adapter'
    return
  endif
  call chansend(job, a:text)
  call chanclose(job, 'stdin')
endfunction

command! OrsusAsk call <SID>ask('')
xnoremap <silent> <Plug>(OrsusSelection) :<C-U>call <SID>ask(OrsusSelectedText())<CR>
