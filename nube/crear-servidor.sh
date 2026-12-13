#!/bin/bash
# ZORBO · crea el servidor gratis en Oracle Cloud (se pega en la Cloud Shell de Oracle).
# Uso:  bash crear-servidor.sh 'NUBE:url|llave|token'
# Se puede repetir sin miedo: si algo ya existe, lo reutiliza.
LINE="$1"
if [[ "$LINE" != NUBE:* ]]; then echo "Falta tu línea NUBE:... (cópiala del chat, entre comillas simples)"; exit 1; fi
IFS='|' read -r URL KEY TOKEN <<< "${LINE#NUBE:}"
C="${OCI_TENANCY:?No estoy en la Cloud Shell de Oracle}"
NAME=zorbo
say(){ echo ""; echo "▶ $*"; }
q(){ oci "$@" 2>/dev/null; }

say "Comprobando que tus datos ya están en Supabase…"
HAS=$(curl -s -X POST "$URL/rest/v1/rpc/zorbo_list" -H "apikey: $KEY" -H "Content-Type: application/json" -d "{\"p_token\":\"$TOKEN\"}")
if ! echo "$HAS" | grep -q '"config.json"' || ! echo "$HAS" | grep -q '"_servidor.zip"'; then
  echo "Aún no veo los datos del Redmi en Supabase. Haz primero el PASO 1 de la guía (actualizar el Redmi) y repite."
  exit 1
fi
echo "OK"

say "Red (1/4)"
VCN=$(q network vcn list -c "$C" --display-name zorbo-red --query 'data[0].id' --raw-output)
if [ -z "$VCN" ] || [ "$VCN" = "None" ]; then
  VCN=$(oci network vcn create -c "$C" --cidr-blocks '["10.0.0.0/16"]' --display-name zorbo-red --dns-label zorbo --wait-for-state AVAILABLE --query data.id --raw-output)
fi
IGW=$(q network internet-gateway list -c "$C" --vcn-id "$VCN" --query 'data[0].id' --raw-output)
if [ -z "$IGW" ] || [ "$IGW" = "None" ]; then
  IGW=$(oci network internet-gateway create -c "$C" --vcn-id "$VCN" --is-enabled true --display-name zorbo-igw --wait-for-state AVAILABLE --query data.id --raw-output)
fi
RT=$(oci network vcn get --vcn-id "$VCN" --query 'data."default-route-table-id"' --raw-output)
oci network route-table update --rt-id "$RT" --force --route-rules "[{\"destination\":\"0.0.0.0/0\",\"destinationType\":\"CIDR_BLOCK\",\"networkEntityId\":\"$IGW\"}]" >/dev/null
SL=$(oci network vcn get --vcn-id "$VCN" --query 'data."default-security-list-id"' --raw-output)
oci network security-list update --security-list-id "$SL" --force --ingress-security-rules '[{"source":"0.0.0.0/0","protocol":"6","tcpOptions":{"destinationPortRange":{"min":22,"max":22}}},{"source":"0.0.0.0/0","protocol":"6","tcpOptions":{"destinationPortRange":{"min":48766,"max":48766}}}]' >/dev/null
SUB=$(q network subnet list -c "$C" --vcn-id "$VCN" --query 'data[0].id' --raw-output)
if [ -z "$SUB" ] || [ "$SUB" = "None" ]; then
  SUB=$(oci network subnet create -c "$C" --vcn-id "$VCN" --cidr-block 10.0.0.0/24 --display-name zorbo-subred --dns-label sub --wait-for-state AVAILABLE --query data.id --raw-output)
fi
echo "OK"

say "Llave para entrar al servidor (2/4)"
[ -f ~/.ssh/zorbo ] || ssh-keygen -t ed25519 -N "" -f ~/.ssh/zorbo -q
echo "OK"

say "Instalación automática (3/4)"
cat > /tmp/zorbo-init.sh <<INIT
#!/bin/bash
mkdir -p /home/ubuntu/.nextark
cat > /home/ubuntu/.nextark/nube.json <<'J'
{"url": "$URL", "key": "$KEY", "token": "$TOKEN"}
J
chown -R ubuntu:ubuntu /home/ubuntu/.nextark
apt-get update -y -q && apt-get install -y -q unzip python3 curl
cat > /usr/local/bin/zorbo-actualizar <<'UPD'
#!/bin/bash
set -e
T=\$(mktemp -d)
python3 -I - /home/ubuntu/.nextark/nube.json "\$T/s.zip" <<'PY'
import json,sys,urllib.request,base64,gzip
c=json.load(open(sys.argv[1]))
r=urllib.request.Request(c["url"].rstrip("/")+"/rest/v1/rpc/zorbo_get",data=json.dumps({"p_token":c["token"],"p_name":"_servidor.zip"}).encode(),headers={"apikey":c["key"],"Content-Type":"application/json"},method="POST")
row=json.load(urllib.request.urlopen(r,timeout=120))
open(sys.argv[2],"wb").write(gzip.decompress(base64.b64decode(row["gz"])))
PY
cd "\$T" && unzip -q -o s.zip && bash "\$(find . -name instalar-nube.sh | head -1)"
UPD
chmod +x /usr/local/bin/zorbo-actualizar
/usr/local/bin/zorbo-actualizar > /var/log/zorbo-instalar.log 2>&1
touch /var/log/zorbo-listo
INIT
echo "OK"

say "Creando el servidor (4/4). Si Oracle dice que no tiene sitio, lo reintento solo hasta 20 minutos…"
ID=$(q compute instance list -c "$C" --display-name $NAME --lifecycle-state RUNNING --query 'data[0].id' --raw-output)
if [ -z "$ID" ] || [ "$ID" = "None" ]; then
  IMG=$(oci compute image list -c "$C" --operating-system "Canonical Ubuntu" --operating-system-version "24.04" --shape VM.Standard.A1.Flex --sort-by TIMECREATED --sort-order DESC --query 'data[0].id' --raw-output)
  ADS=$(oci iam availability-domain list -c "$C" --query 'data[].name' --raw-output | tr -d '[]", ' | grep -v '^$')
  END=$((SECONDS+1200))
  while [ -z "$ID" ] || [ "$ID" = "None" ]; do
    for AD in $ADS; do
      OUT=$(oci compute instance launch -c "$C" --availability-domain "$AD" --shape VM.Standard.A1.Flex \
        --shape-config '{"ocpus":2,"memoryInGBs":12}' --image-id "$IMG" --subnet-id "$SUB" --assign-public-ip true \
        --display-name $NAME --ssh-authorized-keys-file ~/.ssh/zorbo.pub --user-data-file /tmp/zorbo-init.sh \
        --boot-volume-size-in-gbs 50 --wait-for-state RUNNING --query data.id --raw-output 2>&1)
      if [[ "$OUT" == ocid1.instance* ]]; then ID="$OUT"; break; fi
      echo "  · $AD: sin sitio ahora mismo ($(echo "$OUT" | grep -o '"message": "[^"]*' | head -1 | cut -c13-))"
    done
    [ -n "$ID" ] && [ "$ID" != "None" ] && break
    if [ $SECONDS -gt $END ]; then echo "Oracle sigue sin sitio. Vuelve a pegar el mismo comando más tarde (de noche suele haber)."; exit 2; fi
    sleep 60
  done
fi
IP=$(oci compute instance list-vnics --instance-id "$ID" --query 'data[0]."public-ip"' --raw-output)
echo "OK · servidor creado en $IP"
cat > ~/zorbo.sh <<S
#!/bin/bash
ssh -o StrictHostKeyChecking=accept-new -i ~/.ssh/zorbo ubuntu@$IP "\$@"
S
chmod +x ~/zorbo.sh

say "Esperando a que termine de instalarse (unos 5-8 minutos)…"
for i in $(seq 1 60); do
  if ~/zorbo.sh -o ConnectTimeout=8 -o BatchMode=yes test -f /var/log/zorbo-listo 2>/dev/null; then break; fi
  sleep 15; echo -n "."
done
echo ""
~/zorbo.sh -o BatchMode=yes "tail -n 3 /var/log/zorbo-instalar.log; nextark estado" 2>/dev/null
echo ""
echo "=============================================="
echo " ✔ SERVIDOR ZORBO EN LA NUBE: $IP"
echo "   Panel:  http://$IP:48766/zorbo  (pon tu código de casa)"
echo "   Para entrar otra vez:  ~/zorbo.sh   (y dentro: nextark estado | log | gmail)"
echo "=============================================="
echo ""
echo "ÚLTIMO PASO: Gmail con tu contraseña de aplicación NUEVA."
read -r -p "¿La tienes ya? Escribe s y pulsa Intro (o n para hacerlo luego): " R
if [ "$R" = "s" ] || [ "$R" = "S" ]; then ~/zorbo.sh -t nextark gmail; fi
