# Chamonitor for Fedora Workstation

A GNOME Shell 51 extension for external monitors. Choose Coding, Movie or Night from the top bar, or edit the profiles in Preferences. The extension uses the original Chamonitor menu icon and runs automatically when enabled. All GNOME code lives here, separate from the Swift app.

## Install

Run these commands from the repository root on Fedora Workstation with GNOME Shell 51. Check your version with `gnome-shell --version`.

```sh
./gnome/pack.sh
gnome-extensions install dist/chamonitor@mustafa-salah-1.github.io.shell-extension.zip
```

Log out and back in so GNOME discovers the new extension. Enable Chamonitor in Extensions or run

```sh
gnome-extensions enable chamonitor@mustafa-salah-1.github.io
```

To update, rebuild and use `gnome-extensions install --force` with the same ZIP, then log out and back in. To remove the extension, run `gnome-extensions uninstall chamonitor@mustafa-salah-1.github.io`.

## Monitor controls

Select a monitor in the top bar menu. Automatic picks the first external display. An explicit selection follows the connector, so moving the cable may require selecting another port. Built-in screens and mirrored groups are excluded.

Software dimming and warmth work without additional packages. These use a non-interactive shade over the selected display. The shade can appear in screenshots and disappears on pause or disable. Warmth is an approximation and does not modify the system color profile or GNOME Night Light.

For hardware brightness, contrast, speaker volume or input switching, enable DDC/CI in the monitor menu and install [ddcutil](https://www.ddcutil.com/).

```sh
sudo dnf install ddcutil
ddcutil detect
```

If there are no `/dev/i2c-*` devices, load the kernel module with `sudo modprobe i2c-dev` and run `ddcutil detect` again as your normal user. Select **Refresh monitors** after setup. Chamonitor runs without elevated privileges. It uses the DRM connector's I²C bus and falls back to software when brightness cannot be read or written. Other controls depend on monitor support. A dash indicates an unknown level.

## Using profiles

- Set levels in the menu or use **Save current settings**. In Preferences, expand a profile to rename, reorder or change it. A value of −1 leaves that control alone. Warmth resets to zero in a neutral profile.
- Press **Ctrl + Alt + Super + 1–6** to choose profiles in order, or **Ctrl + Alt + Super + ↑/↓** for ten-point brightness steps.
- **Match laptop brightness** uses GNOME's built-in display brightness scale when available. Moving the external brightness slider turns matching off.
- Under **Automation**, choose an app to use a temporary picture profile. Leaving the app restores the previous settings. App rules leave volume and input alone.
- Enable the schedule for local times. Sunrise and sunset require coordinates for your local time zone. Coordinates stay in GSettings. Manual choices last until the next scheduled change or app transition.
- Only a manual profile selection can switch inputs. You may need the monitor's buttons to switch back.
- **Pause for 30 minutes** suspends automation and removes the shade. Hardware settings remain in effect. A manual adjustment resumes the extension.

## Tests

Run `./gnome/tests/run.sh` with GJS and GLib installed. The suite uses an in-memory GSettings backend, temporary DRM fixtures and a fake ddcutil executable. It does not write to any monitor.

Tested on Fedora 45 with GNOME Shell 51.2 in a headless Wayland session. The integration check covered loading, profile changes, software dimming, pause and resume, preferences, and disabling and enabling the extension. Physical DDC/CI writes still need testing with a compatible monitor.
