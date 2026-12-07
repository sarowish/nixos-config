# clangd from LLVM 23, patched for C++26 code that clang can't compile yet.
# Two compile flags, which projects opt into, enable the changes:
#
# - `-Xclang -ftolerate-unimplemented-cxx26` parses annotations, contracts,
#   reflection and splices without their meaning, keeping the declarations
#   around them and references to the names they mention. Go to definition
#   and hover work; diagnostics in such code are unreliable.
# - `-Xclang -fallow-pcm-with-compiler-errors` makes clangd use C++20 modules
#   that have errors, so files importing them still see their declarations.
#
# Without those flags, it behaves as the unpatched clangd. The patch is split
# in two because the clang derivation applies patches inside `clang/`, with
# `clang-tools-extra` (clangd) next to it.
{
  runCommand,
  llvmPackages_23,
}:

let
  clang-unwrapped = llvmPackages_23.clang-unwrapped.overrideAttrs (old: {
    patches = (old.patches or [ ]) ++ [ ../../../patches/clang-tolerate-unimplemented-cxx26.patch ];
    # Unpacking only makes `clang/` writable.
    postPatch = (old.postPatch or "") + ''
      chmod -R u+w ../clang-tools-extra
      patch -p1 -d ../clang-tools-extra < ${../../../patches/clangd-tolerate-unimplemented-cxx26.patch}
    '';
  });
  clang-tools = llvmPackages_23.clang-tools.override { inherit clang-unwrapped; };
in
# Only clangd: the other clang tools stay whichever a project provides.
runCommand "clangd-${clang-unwrapped.version}" { } ''
  mkdir -p $out/bin
  ln -s ${clang-tools}/bin/clangd $out/bin/clangd
''
