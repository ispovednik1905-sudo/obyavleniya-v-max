# Russian Trusted Root CA (Минцифры)

Файл `russian_trusted_root_ca.pem` — публичный корневой сертификат «Russian Trusted Root CA»,
нужный контейнерам `api` и `worker` для исходящих TLS-вызовов `https://platform-api2.max.ru`.
Сертификат не является секретом и хранится в репозитории.

- CN: `Russian Trusted Root CA`
- SHA-256 (отпечаток DER): `D2:6D:2D:02:31:B7:C3:9F:92:CC:73:85:12:BA:54:10:35:19:E4:40:5D:68:B5:BD:70:3E:97:88:CA:8E:CF:31`
- Действителен до: 2032-02-27

## Обновление / повторная загрузка

```bash
curl -fsSL -o infra/certs/russian_trusted_root_ca.pem \
  https://gu-st.ru/content/lending/russian_trusted_root_ca_pem.crt
openssl x509 -in infra/certs/russian_trusted_root_ca.pem -noout -fingerprint -sha256
```

Если `openssl` недоступен (Windows), отпечаток DER можно посчитать так:

```powershell
$pem = Get-Content -Raw infra/certs/russian_trusted_root_ca.pem
$b64 = ($pem -replace '-----[^-]+-----', '') -replace '\s', ''
$sha = [System.Security.Cryptography.SHA256]::Create()
(($sha.ComputeHash([Convert]::FromBase64String($b64))) | ForEach-Object { $_.ToString('X2') }) -join ':'
```

Отпечаток должен совпасть с указанным выше. Если он отличается, сертификат не коммитить:
зафиксировать расхождение и обновить этот README.

## Docker

`Dockerfile` копирует файл в `/usr/local/share/ca-certificates/russian_trusted_root_ca.crt`,
выполняет `update-ca-certificates` и задаёт `NODE_EXTRA_CA_CERTS`, потому что встроенный
`fetch` Node.js не читает системный trust store.

## Host

`scripts/vps-bootstrap.sh` устанавливает тот же сертификат на хост (для `curl` и диагностики):

```bash
install -m 0644 infra/certs/russian_trusted_root_ca.pem /usr/local/share/ca-certificates/russian_trusted_root_ca.crt
update-ca-certificates
```

Sub CA не пинить: он истекает 2027-03-06, MAX ротирует его самостоятельно.