return {
    -- A function, to pass the project's compilation database: clangd looks
    -- for one above each file, and the C++20 modules a project imports may
    -- live elsewhere (in a dependency, or the standard library's std module).
    cmd = function(dispatchers, config)
        local cmd = { 'clangd', '--background-index', '--experimental-modules-support' }
        local root = config.root_dir
        if root and vim.uv.fs_stat(root .. '/compile_commands.json') then
            table.insert(cmd, '--compile-commands-dir=' .. root)
            -- Take the standard library from the compiler the database names,
            -- instead of the clang-tools wrapper's. Only with a database: the
            -- wrapper adds no headers of its own once this is passed.
            table.insert(cmd, '--query-driver=/nix/store/*-gcc-wrapper-*/bin/*,/nix/store/*-clang-wrapper-*/bin/*')
        end
        return vim.lsp.rpc.start(cmd, dispatchers, { cwd = root })
    end,
    root_markers = { 'compile_commands.json', 'compile_flags.txt' },
    filetypes = { 'c', 'cpp' },
}
