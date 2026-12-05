# SPDX-License-Identifier: Apache-2.0
FROM ecofacis/xfsc-orce:2.0.15@sha256:cd1ca5f52fb3f907daebc5e1de0dc2032b14d1541b246cedde79b03a47a30973
USER root
COPY package.json package-lock.json /opt/ocm-dependencies/
RUN cd /opt/ocm-dependencies && npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && chmod -R a+rX /opt/ocm-dependencies
USER 1000:1000
