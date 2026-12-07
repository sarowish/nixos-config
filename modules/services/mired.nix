{ inputs, ... }:
{
  flake.modules.nixos.mired =
    { pkgs, ... }:
    let
      mired = inputs.mired.packages.${pkgs.stdenv.hostPlatform.system}.default;
    in
    {
      environment.systemPackages = [ mired ];
      # Required so wantedBy generates a drop-in rather than shadowing the unit.
      systemd.packages = [ mired ];
      systemd.user.services.mired.wantedBy = [ "graphical-session.target" ];
    };
}
