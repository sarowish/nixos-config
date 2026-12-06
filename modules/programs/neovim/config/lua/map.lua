local set = vim.keymap.set

set('i', 'jk', '<Esc>')

set('n', '<C-h>', '<C-w>h', { remap = true })
set('n', '<C-j>', '<C-w>j', { remap = true })
set('n', '<C-k>', '<C-w>k', { remap = true })
set('n', '<C-l>', '<C-w>l', { remap = true })

set('n', '<leader>q', ':q<CR>')
set('n', '<leader>a', ':w<CR>')
set('n', '<leader>x', ':x<CR>')
set('n', '<leader>h', ':noh<CR>')
