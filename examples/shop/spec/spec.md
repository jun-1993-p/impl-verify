## T01 합계

~~~json
{
 "id": "T01",
 "title": "합계",
 "folder": "pricing",
 "tests": [
  {
   "scenario": "정상"
  },
  {
   "scenario": "경계"
  },
  {
   "scenario": "rejects zero count"
  }
 ]
}
~~~
## T02 쿠폰

~~~json
{
 "id": "T02",
 "title": "쿠폰",
 "folder": "coupon",
 "tests": [
  {
   "scenario": "valid coupon"
  },
  {
   "scenario": "expired coupon"
  }
 ]
}
~~~
## T03 재고

~~~json
{
 "id": "T03",
 "title": "재고",
 "folder": "stock",
 "tests": [
  {
   "scenario": "enough stock"
  },
  {
   "scenario": "sold out stock"
  }
 ]
}
~~~
## T04 주문 상태

~~~json
{
 "id": "T04",
 "title": "주문 상태",
 "folder": "order",
 "tests": [
  {
   "scenario": "정상"
  },
  {
   "scenario": "예외"
  }
 ]
}
~~~
## T05 환불

~~~json
{
 "id": "T05",
 "title": "환불",
 "folder": "refund",
 "tests": [
  {
   "scenario": "정상"
  }
 ]
}
~~~
