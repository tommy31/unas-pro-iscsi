{{/* Name of the chart, used in labels. */}}
{{- define "unas-csi.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/* Name of the objects of the release. */}}
{{- define "unas-csi.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 52 | trimSuffix "-" }}
{{- else if contains .Chart.Name .Release.Name }}
{{- .Release.Name | trunc 52 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name .Chart.Name | trunc 52 | trimSuffix "-" }}
{{- end }}
{{- end }}

{{/*
Name of the CSI driver. It is compiled into the binary: the CSIDriver object,
the StorageClass and the kubelet plugin directory must all carry it.
*/}}
{{- define "unas-csi.driverName" -}}
iscsi.csi.unas.lan
{{- end }}

{{/* Labels of every object. */}}
{{- define "unas-csi.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
app.kubernetes.io/name: {{ include "unas-csi.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: unas-iscsi
{{- end }}

{{/* Labels that select the pods of one component. Call with (dict "root" . "component" "controller"). */}}
{{- define "unas-csi.selectorLabels" -}}
app.kubernetes.io/name: {{ include "unas-csi.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/* Image of the driver. */}}
{{- define "unas-csi.image" -}}
{{- printf "%s:%s" .Values.image.repository (default .Chart.AppVersion .Values.image.tag) }}
{{- end }}

{{/* Directory the kubelet looks for the socket of the driver in. */}}
{{- define "unas-csi.pluginDir" -}}
{{- printf "%s/plugins/%s" (trimSuffix "/" .Values.kubeletDir) (include "unas-csi.driverName" .) }}
{{- end }}

{{/*
Stops the rendering when a value without default is missing or malformed: a
chart installed half configured would leave claims pending without a clear cause.
*/}}
{{- define "unas-csi.validate" -}}
{{- $url := required "nas.url is required: the volume API of the NAS, such as https://192.168.1.106/unas-iscsi/csi/v1" .Values.nas.url }}
{{- if not (hasPrefix "https://" $url) }}
{{- fail (printf "nas.url must start with https:// (got %q): the token is never sent in clear" $url) }}
{{- end }}
{{- $_ := required "nas.existingSecret is required: the name of a Secret with the keys token and ca.crt (the chart never creates it)" .Values.nas.existingSecret }}
{{- if .Values.storageClass.create }}
{{- $portal := required "storageClass.portal is required: the iSCSI portal of the NAS, such as 192.168.1.106:3260" .Values.storageClass.portal }}
{{- if not (regexMatch "^[0-9]{1,3}(\\.[0-9]{1,3}){3}:[0-9]{1,5}$" $portal) }}
{{- fail (printf "storageClass.portal must be an IPv4 address and a port, such as 192.168.1.106:3260 (got %q)" $portal) }}
{{- end }}
{{- if not (has .Values.storageClass.provisioning (list "thin" "thick")) }}
{{- fail (printf "storageClass.provisioning must be thin or thick (got %q)" (toString .Values.storageClass.provisioning)) }}
{{- end }}
{{- if not (has .Values.storageClass.fsType (list "ext4" "xfs")) }}
{{- fail (printf "storageClass.fsType must be ext4 or xfs (got %q)" (toString .Values.storageClass.fsType)) }}
{{- end }}
{{- if not (kindIs "bool" .Values.storageClass.writeCache) }}
{{- fail "storageClass.writeCache must be true or false" }}
{{- end }}
{{- end }}
{{- end }}

{{/* Security context of every container that needs no privilege. */}}
{{- define "unas-csi.restrictedSecurityContext" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop:
    - ALL
{{- end }}
