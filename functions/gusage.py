"""Uso real da Places API no mês corrente, via Cloud Monitoring.

Soma request_count do serviço places.googleapis.com agrupado por método:
métodos Search* → 'search', *PhotoMedia* → 'media', demais → 'other'.

Pré-requisitos no projeto GCP:
  - API monitoring.googleapis.com ativada
  - roles/monitoring.viewer na service account que roda as functions
"""

import json
import os
import urllib.parse
import urllib.request
from datetime import datetime, timezone

import google.auth
from google.auth.transport.requests import Request

_creds = None
_project = None


def _credentials():
    global _creds, _project
    if _creds is None:
        _creds, _project = google.auth.default(
            scopes=['https://www.googleapis.com/auth/cloud-platform'])
    if not _creds.valid:
        _creds.refresh(Request())
    project = _project or os.environ.get('GOOGLE_CLOUD_PROJECT') \
        or os.environ.get('GCLOUD_PROJECT')
    if not project:
        raise RuntimeError('projeto GCP indeterminado')
    return _creds.token, project


def monthly_usage() -> dict:
    token, project = _credentials()
    now = datetime.now(timezone.utc)
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    params = urllib.parse.urlencode({
        'filter': 'metric.type="serviceruntime.googleapis.com/api/request_count" '
                  'AND resource.labels.service="places.googleapis.com"',
        'interval.startTime': start.strftime('%Y-%m-%dT%H:%M:%SZ'),
        'interval.endTime': now.strftime('%Y-%m-%dT%H:%M:%SZ'),
    })
    url = f'https://monitoring.googleapis.com/v3/projects/{project}/timeSeries?{params}'
    totals = {'search': 0, 'media': 0, 'other': 0}
    while url:
        req = urllib.request.Request(
            url, headers={'Authorization': f'Bearer {token}'})
        with urllib.request.urlopen(req, timeout=30) as res:
            data = json.load(res)
        for ts in data.get('timeSeries', []):
            labels = ts.get('resource', {}).get('labels') or {}
            method = labels.get('method', '')
            n = sum(int(p.get('value', {}).get('int64Value') or 0)
                    for p in ts.get('points', []))
            if 'Photo' in method:
                totals['media'] += n
            elif 'Search' in method:
                totals['search'] += n
            else:
                totals['other'] += n
        nxt = data.get('nextPageToken')
        url = f'{url}&pageToken={nxt}' if nxt else None
    return {
        'month': start.strftime('%Y-%m'),
        'total': sum(totals.values()),
        **totals,
    }
