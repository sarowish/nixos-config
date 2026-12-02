{
  flake.modules.homeManager.jujutsu =
    { config, pkgs, ... }:

    {
      home.packages = with pkgs; [
        lazyjj
      ];

      programs.jujutsu = {
        enable = true;

        settings = {
          "$schema" = "https://jj-vcs.github.io/jj/latest/config-schema.json";

          user = with config.programs.git.settings.user; {
            name = name;
            email = email;
          };

          ui.default-command = "log";

          aliases.history = {
            definition = [
              "log"
              "-r"
              "..@"
            ];
            doc = "Show all revision history";
          };

          signing = {
            behavior = "drop";
            backend = "ssh";
            key = "~/.ssh/id_ed25519.pub";
          };

          revsets.git-sign-on-push = "~signed() & mine()";
        };
      };
    };
}
