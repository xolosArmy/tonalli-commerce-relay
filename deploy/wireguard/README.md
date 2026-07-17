# WireGuard staging tunnel

Goal: expose `relay-staging.xolosarmy.xyz` through a public VPS while keeping the Acer off the public internet.

## Topology

```text
Internet
  -> VPS public IP: 80/443
  -> Caddy reverse_proxy
  -> WireGuard tunnel
  -> Acer WireGuard IP:3000
  -> Docker Compose web service
```

Example tunnel addressing:

| Host | WireGuard IP | Role |
| --- | --- | --- |
| VPS | `10.66.0.1/24` | Public peer and HTTPS reverse proxy |
| Acer | `10.66.0.2/24` | Private peer running Docker Compose |

## VPS peer

The VPS is the public WireGuard peer. Open one UDP port for WireGuard, for example `51820/udp`, plus `80/tcp` and `443/tcp` for Caddy.

Example `/etc/wireguard/wg0.conf` shape:

```ini
[Interface]
Address = 10.66.0.1/24
ListenPort = 51820
PrivateKey = <VPS_PRIVATE_KEY>

[Peer]
PublicKey = <ACER_PUBLIC_KEY>
AllowedIPs = 10.66.0.2/32
```

## Acer peer

The Acer is the private peer. It dials out to the VPS and should keep the tunnel alive.

Example `/etc/wireguard/wg0.conf` shape:

```ini
[Interface]
Address = 10.66.0.2/24
PrivateKey = <ACER_PRIVATE_KEY>

[Peer]
PublicKey = <VPS_PUBLIC_KEY>
Endpoint = <VPS_PUBLIC_IP>:51820
AllowedIPs = 10.66.0.1/32
PersistentKeepalive = 25
```

## Docker binding

Set `WEB_BIND_IP=10.66.0.2` in `apps/web/.env.staging` so Docker publishes port `3000` only on the Acer WireGuard interface.

Do not publish port `3000` on `0.0.0.0`. Do not open port `3000` to the public internet.

## AllowedIPs notes

Use the narrowest routing that works:

- VPS peer for Acer: `AllowedIPs = 10.66.0.2/32`
- Acer peer for VPS: `AllowedIPs = 10.66.0.1/32`

Do not use `0.0.0.0/0` unless intentionally routing all Acer traffic through the VPS.
