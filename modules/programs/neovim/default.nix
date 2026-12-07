{
  flake.modules.homeManager.neovim =
    { pkgs, config, ... }:
    let
      inherit (config.lib.file) mkOutOfStoreSymlink;
      home = config.home.homeDirectory;
    in
    {
      xdg.configFile.nvim = {
        source = mkOutOfStoreSymlink "${home}/nixos-config/modules/programs/neovim/config";
        recursive = true;
      };

      # mired is C++26 with reflection and contracts, built by GCC 16, which
      # clang can't compile yet. The patched clangd (see _clangd.nix) reads
      # its GCC compilation database: drop GCC-only flags, and parse what
      # clang doesn't implement without its meaning. The paths also cover the
      # modules mired imports: its xmake packages and GCC's std module.
      # Diagnostics are off, as code relying on reflection gets ones GCC
      # doesn't give.
      xdg.configFile."clangd/config.yaml".text = ''
        If:
          PathMatch:
            - '${home}/mired/.*'
            - '${home}/\.xmake/packages/.*'
            - '/nix/store/[^/]*-gcc-[^/]*/include/c\+\+/.*'
        CompileFlags:
          Remove:
            - -freflection
            - -fcontracts
            - -fcontract-evaluation-semantic=*
            - -fmodules
            - -fmodule-mapper=*
            - -fhardened
          Add:
            - -Xclang
            - -ftolerate-unimplemented-cxx26
            - -Xclang
            - -fallow-pcm-with-compiler-errors
        Diagnostics:
          Suppress: '*'
      '';

      programs.neovim = {
        enable = true;
        viAlias = true;
        vimAlias = true;
        defaultEditor = true;
        sideloadInitLua = true;

        extraPackages = with pkgs; [
          nixd
          lua-language-server
          tree-sitter
          typescript-language-server
          # After a project's own clangd on PATH, if it has one.
          (callPackage ./_clangd.nix { })
        ];
      };
    };
}
