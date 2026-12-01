# Home Assistant on the Mac mini: install plan

**PLAN ONLY, HARI INSTALLS.** Nothing here has been run. The code in `HariAICore/HomeAssistant` is tested against recorded fixtures only and has never contacted a real Home Assistant or device.

## Goal
The hub's Home page shows the thermostat, room temperatures and scenes, and can set a target or run a scene. Home Assistant (HA) is the single local gateway; `HomeAssistantClient` talks to its REST API.

## 1. Install HA on the Mac mini (pick one)
- **Docker (recommended):** run the `ghcr.io/home-assistant/home-assistant:stable` image with a persistent `/config` volume and host networking (needed for HomeKit/mDNS discovery; on macOS Docker Desktop host networking is limited, so use the app option if discovery fails).
- **Home Assistant macOS app / a small Linux VM:** use when Docker cannot see the local network.
Keep HA on the home network only. Reach it from other devices over Tailscale, never port-forwarded.

## 2. Pair the Ecobee thermostat
1. In HA: Settings > Devices & services > Add integration > **HomeKit Controller**.
2. Put the Ecobee in HomeKit pairing mode and enter its 8-digit setup code (printed on the device or shown in its menu).
3. The thermostat appears as a `climate.<name>` entity. Note that id and give it to the hub config as the climate entity.
4. SwitchBot temperature/humidity sensors: add the **SwitchBot** integration (Bluetooth or cloud) so they appear as `sensor.<room>_temperature` and `sensor.<room>_humidity` with `device_class` set.
5. Create scenes in HA (`scene.<name>`); they show up on the Home page automatically.

## 3. Long-lived token in the Keychain
1. HA profile page > Security > **Long-lived access tokens** > Create.
2. Store it in the macOS Keychain (a generic password item for the hub). The app supplies it through `TokenProvider`; it is never written to a file, a log, a git repo or an error message.
3. Rotate by deleting the token in HA and creating a new one.

## 4. Client behavior to expect
- Target temperature is clamped to 60-85 F before sending; NaN or infinity is refused.
- Scenes need a confirmation token (the UI's second tap) and it expires after 30 seconds.
- Errors are typed: bad token (401), missing entity (404), timeout, offline.

## 5. Checklist for Hari
- [ ] HA installed and reachable on the Mac mini
- [ ] Ecobee paired, climate entity id noted
- [ ] SwitchBot sensors visible
- [ ] Token created and stored in the Keychain
- [ ] Hub pointed at the HA base URL (Tailscale address)
