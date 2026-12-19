{ inputs, ... }:
{
  flake.modules.nixos.keyboard =
    { pkgs, ... }:

    {
      services.xserver.xkb = {
        layout = "eria,us,tr";
        variant = "vim,,";
        options = "grp:alt_space_toggle,caps:ctrl_shifted_capslock";
        extraLayouts.eria = {
          description = "Eria";
          languages = [ "eng" ];
          # The upstream file defines eria(basic). The vim variant adds h, j, k
          # and l on AltGr+c, s, n and t, the home-row keys under the right hand.
          symbolsFile = pkgs.concatText "eria" [
            "${inputs.eria}/xkb/symbols/eria"
            (pkgs.writeText "eria-vim" ''

              partial alphanumeric_keys
              xkb_symbols "vim" {
                  include "eria(basic)"

                  key <AC07> { [ c, C, h, H ] };
                  key <AC08> { [ s, S, j, J ] };
                  key <AC09> { [ n, N, k, K ] };
                  key <AC10> { [ t, T, l, L ] };

                  include "level3(ralt_switch)"
              };
            '')
          ];
        };
      };

      console = {
        useXkbConfig = true;
        earlySetup = true;
      };
    };
}
