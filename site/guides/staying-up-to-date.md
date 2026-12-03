# Staying up to date

The plugin does not check for updates itself. Claude Code updates a plugin automatically when the marketplace it came from has auto-update turned on, and that is off by default for a marketplace you added yourself, such as `AqueGen/model-routing`.

To turn it on, run `/plugin`, go to the **Marketplaces** tab, select the marketplace and turn auto-update on in its menu. After a session starts, Claude Code then refreshes the marketplace and updates the installed copy; when you see `Plugin updated: model-routing - Run /reload-plugins to apply`, run `/reload-plugins`, or the new version loads on your next launch.

To update by hand, either open the plugin on the **Installed** tab in `/plugin` and select **Update now**, or run `claude plugin update model-routing@model-routing` in your shell. `claude plugin marketplace update model-routing` refreshes only the catalog listing and leaves the installed copy where it is.

The dispatch log and the `requireOpusReason` setting survive an update. Release notes are on the [releases page](https://github.com/AqueGen/model-routing/releases).
