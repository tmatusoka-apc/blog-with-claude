FROM amazon/dynamodb-local:3.3.2
# 空の名前つきボリュームは、この保存先の所有者を引き継ぐ（rootでの実行を避けるため）
RUN mkdir -p /home/dynamodblocal/data
