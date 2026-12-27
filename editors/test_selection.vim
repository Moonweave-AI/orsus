" Run with an empty Vim or Neovim configuration.
source orsus.vim
call setline(1, ['before', 'x 中文 test', 'after'])
execute "normal! 2G0llvl\<Esc>"
call assert_equal('中文', OrsusSelectedText())
execute "normal! 2G0V\<Esc>"
call assert_equal('x 中文 test', OrsusSelectedText())
if !empty(v:errors)
  cquit
endif
qa!
