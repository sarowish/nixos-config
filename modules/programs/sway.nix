{
  flake.modules.nixos.sway = {
    programs.sway = {
      enable = true;
      extraOptions = [ "--unsupported-gpu" ];
      extraPackages = [ ];
    };
  };

  flake.modules.homeManager.sway =
    {
      config,
      osConfig,
      ...
    }:
    let
      modifier = "Mod4";
    in
    {
      wayland.windowManager.sway = {
        enable = true;
        package = null;
        checkConfig = false;

        systemd = {
          enable = true;
          dbusImplementation = osConfig.services.dbus.implementation;
        };

        config = {
          inherit modifier;
          terminal = "foot";
          focus.followMouse = "yes";
          workspaceAutoBackAndForth = true;

          input."type:keyboard" = with osConfig.services.xserver.xkb; {
            xkb_layout = ''"${layout}"'';
            xkb_variant = ''"${variant}"'';
            xkb_options = ''"${options}"'';
          };

          output = {
            DP-1 = {
              mode = "2560x1440@165Hz";
              pos = "0 0";
              scale = "1";
            };
            HDMI-A-1 = {
              mode = "1920x1080@60Hz";
              pos = "2560 360";
              scale = "1";
            };
          };

          seat."*" = {
            xcursor_theme = "${config.home.pointerCursor.name} ${toString config.home.pointerCursor.size}";
          };

          keybindings = {
            "${modifier}+Return" = "exec foot";
            "${modifier}+Shift+Return" = "exec alacritty";
            "${modifier}+l" = "kill";
            "${modifier}+Shift+r" = "reload";
            "${modifier}+Alt+q" = "exit";
            "${modifier}+Shift+e" =
              "exec swaynag -t warning -m 'Exit sway?' -b 'Yes, exit sway' 'swaymsg exit'";

            "${modifier}+c" = "focus left";
            "${modifier}+s" = "focus down";
            "${modifier}+n" = "focus up";
            "${modifier}+t" = "focus right";
            "${modifier}+Left" = "focus left";
            "${modifier}+Down" = "focus down";
            "${modifier}+Up" = "focus up";
            "${modifier}+Right" = "focus right";

            "${modifier}+Shift+c" = "move left";
            "${modifier}+Shift+s" = "move down";
            "${modifier}+Shift+n" = "move up";
            "${modifier}+Shift+t" = "move right";
            "${modifier}+Shift+Left" = "move left";
            "${modifier}+Shift+Down" = "move down";
            "${modifier}+Shift+Up" = "move up";
            "${modifier}+Shift+Right" = "move right";

            "${modifier}+Tab" = "workspace back_and_forth";
            "${modifier}+1" = "workspace number 1";
            "${modifier}+2" = "workspace number 2";
            "${modifier}+3" = "workspace number 3";
            "${modifier}+4" = "workspace number 4";
            "${modifier}+5" = "workspace number 5";
            "${modifier}+6" = "workspace number 6";
            "${modifier}+7" = "workspace number 7";
            "${modifier}+8" = "workspace number 8";
            "${modifier}+9" = "workspace number 9";

            "${modifier}+Shift+1" = "move container to workspace number 1";
            "${modifier}+Shift+2" = "move container to workspace number 2";
            "${modifier}+Shift+3" = "move container to workspace number 3";
            "${modifier}+Shift+4" = "move container to workspace number 4";
            "${modifier}+Shift+5" = "move container to workspace number 5";
            "${modifier}+Shift+6" = "move container to workspace number 6";
            "${modifier}+Shift+7" = "move container to workspace number 7";
            "${modifier}+Shift+8" = "move container to workspace number 8";
            "${modifier}+Shift+9" = "move container to workspace number 9";

            "${modifier}+f" = "fullscreen toggle";
            "${modifier}+u" = "floating toggle";
            "${modifier}+Shift+u" = "focus mode_toggle";
            "${modifier}+w" = "layout tabbed";
            "${modifier}+e" = "layout toggle split";
            "${modifier}+b" = "splith";
            "${modifier}+v" = "splitv";
            "${modifier}+r" = "mode resize";
          };

          modes.resize = {
            c = "resize shrink width 10 px";
            s = "resize grow height 10 px";
            n = "resize shrink height 10 px";
            t = "resize grow width 10 px";
            Left = "resize shrink width 10 px";
            Down = "resize grow height 10 px";
            Up = "resize shrink height 10 px";
            Right = "resize grow width 10 px";
            Escape = "mode default";
            Return = "mode default";
          };
        };
      };
    };
}
