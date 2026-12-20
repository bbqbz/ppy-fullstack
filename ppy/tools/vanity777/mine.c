/* CREATE2 vanity miner: argv target low bits */
#include <stdio.h>
#include <stdint.h>
#include <string.h>
#include <stdlib.h>
#include <pthread.h>
#include <time.h>

static const uint64_t RC[24] = {
  0x0000000000000001ULL,0x0000000000008082ULL,0x800000000000808aULL,0x8000000080008000ULL,
  0x000000000000808bULL,0x0000000080000001ULL,0x8000000080008081ULL,0x8000000000008009ULL,
  0x000000000000008aULL,0x0000000000000088ULL,0x0000000080008009ULL,0x000000008000000aULL,
  0x000000008000808bULL,0x800000000000008bULL,0x8000000000008089ULL,0x8000000000008003ULL,
  0x8000000000008002ULL,0x8000000000000080ULL,0x000000000000800aULL,0x800000008000000aULL,
  0x8000000080008081ULL,0x8000000000008080ULL,0x0000000080000001ULL,0x8000000080008008ULL
};
static const int ROT[24] = {1,3,6,10,15,21,28,36,45,55,2,14,27,41,56,8,25,43,62,18,39,61,20,44};
static const int PILN[24] = {10,7,11,17,18,3,5,16,8,21,24,4,15,23,19,13,12,2,20,14,22,9,6,1};

static void keccakf(uint64_t st[25]) {
  int i, j, round; uint64_t t, bc[5];
  for (round = 0; round < 24; round++) {
    for (i = 0; i < 5; i++) bc[i] = st[i] ^ st[i+5] ^ st[i+10] ^ st[i+15] ^ st[i+20];
    for (i = 0; i < 5; i++) {
      t = bc[(i+4)%5] ^ ((bc[(i+1)%5] << 1) | (bc[(i+1)%5] >> 63));
      for (j = 0; j < 25; j += 5) st[j+i] ^= t;
    }
    t = st[1];
    for (i = 0; i < 24; i++) {
      j = PILN[i]; bc[0] = st[j];
      st[j] = (t << ROT[i]) | (t >> (64 - ROT[i]));
      t = bc[0];
    }
    for (j = 0; j < 25; j += 5) {
      for (i = 0; i < 5; i++) bc[i] = st[j+i];
      for (i = 0; i < 5; i++) st[j+i] ^= (~bc[(i+1)%5]) & bc[(i+2)%5];
    }
    st[0] ^= RC[round];
  }
}

static void keccak256_85(const uint8_t in[85], uint8_t out[32]) {
  uint64_t st[25]; memset(st, 0, sizeof st);
  uint8_t tmp[136]; memset(tmp, 0, 136); memcpy(tmp, in, 85);
  tmp[85] = 0x01; tmp[135] ^= 0x80;
  for (int i = 0; i < 17; i++) {
    uint64_t v = 0; for (int b = 0; b < 8; b++) v |= ((uint64_t)tmp[i*8+b]) << (8*b);
    st[i] ^= v;
  }
  keccakf(st);
  for (int i = 0; i < 4; i++) {
    uint64_t v = st[i]; for (int b = 0; b < 8; b++) out[i*8+b] = (uint8_t)(v >> (8*b));
  }
}

static int hexn(char c) {
  if (c >= '0' && c <= '9') return c-'0';
  if (c >= 'a' && c <= 'f') return c-'a'+10;
  if (c >= 'A' && c <= 'F') return c-'A'+10;
  return -1;
}
static int parse_hex(const char *s, uint8_t *out, int n) {
  if (s[0]=='0' && (s[1]=='x'||s[1]=='X')) s += 2;
  for (int i = 0; i < n; i++) {
    int a = hexn(s[2*i]), b = hexn(s[2*i+1]);
    if (a < 0 || b < 0) return -1;
    out[i] = (uint8_t)((a<<4)|b);
  }
  return 0;
}

typedef struct {
  int id, step; uint64_t base; uint8_t factory[20]; uint8_t inithash[32];
  uint32_t mask, target; uint64_t checked;
  pthread_mutex_t *lock; FILE *out; int *total_found; int target_total;
} Job;

static void *worker(void *arg) {
  Job *j = (Job*)arg;
  uint8_t buf[85]; buf[0]=0xff; memcpy(buf+1,j->factory,20); memcpy(buf+53,j->inithash,32);
  uint8_t *salt = buf+21; memset(salt,0,32); salt[0]=(uint8_t)j->id;
  uint64_t b=j->base; for (int i=0;i<8;i++) salt[15-i]=(uint8_t)((b>>(8*i))&0xff);
  uint64_t n=(uint64_t)j->id; uint8_t out[32];
  while (1) {
    pthread_mutex_lock(j->lock);
    int done = (*j->total_found >= j->target_total);
    pthread_mutex_unlock(j->lock);
    if (done) break;
    for (int i=0;i<8;i++) salt[31-i]=(uint8_t)((n>>(8*i))&0xff);
    keccak256_85(buf,out);
    uint32_t low = ((uint32_t)out[28]<<24)|((uint32_t)out[29]<<16)|((uint32_t)out[30]<<8)|out[31];
    j->checked++;
    if ((low & j->mask) == j->target) {
      char line[220]; int p=0;
      p += sprintf(line+p, "{\"salt\":\"0x");
      for (int i=0;i<32;i++) p += sprintf(line+p, "%02x", salt[i]);
      p += sprintf(line+p, "\",\"address\":\"0x");
      for (int i=12;i<32;i++) p += sprintf(line+p, "%02x", out[i]);
      sprintf(line+p, "\"}\n");
      pthread_mutex_lock(j->lock);
      fputs(line, j->out); fflush(j->out); (*j->total_found)++;
      fprintf(stderr, "FOUND %s", line);
      pthread_mutex_unlock(j->lock);
    }
    n += (uint64_t)j->step;
    if ((j->checked & 0x3fffffULL)==0) fprintf(stderr, "w%d checked=%llu\n", j->id, (unsigned long long)j->checked);
  }
  return NULL;
}

int main(int argc, char **argv) {
  /* usage: mine factory initHash out.jsonl want threads base maskhex targethex */
  if (argc < 9) { fprintf(stderr, "usage: mine factory init out want threads base mask target\n"); return 1; }
  uint8_t factory[20], inithash[32];
  if (parse_hex(argv[1], factory, 20) || parse_hex(argv[2], inithash, 32)) return 1;
  int want = atoi(argv[4]);
  int threads = atoi(argv[5]);
  uint64_t base = strtoull(argv[6], NULL, 10);
  uint32_t mask = (uint32_t)strtoul(argv[7], NULL, 16);
  uint32_t target = (uint32_t)strtoul(argv[8], NULL, 16);
  if (threads < 1) threads = 1; if (threads > 32) threads = 32;
  int existing=0; FILE *rf=fopen(argv[3],"r");
  if (rf){ char line[256]; while(fgets(line,sizeof line,rf)) if(line[0]=='{') existing++; fclose(rf); }
  if (want-existing<=0){ printf("{\"existing\":%d,\"need\":0}\n", existing); return 0; }
  FILE *out=fopen(argv[3],"a"); if(!out) return 1;
  pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER; int total_found=existing;
  pthread_t th[32]; Job jobs[32]; struct timespec t0,t1; clock_gettime(CLOCK_MONOTONIC,&t0);
  for (int i=0;i<threads;i++){
    memset(&jobs[i],0,sizeof(Job));
    jobs[i].id=i+1; jobs[i].step=threads; jobs[i].base=base; jobs[i].mask=mask; jobs[i].target=target;
    memcpy(jobs[i].factory,factory,20); memcpy(jobs[i].inithash,inithash,32);
    jobs[i].lock=&lock; jobs[i].out=out; jobs[i].total_found=&total_found; jobs[i].target_total=want;
    pthread_create(&th[i],NULL,worker,&jobs[i]);
  }
  for (int i=0;i<threads;i++) pthread_join(th[i],NULL);
  clock_gettime(CLOCK_MONOTONIC,&t1);
  double sec=(t1.tv_sec-t0.tv_sec)+(t1.tv_nsec-t0.tv_nsec)/1e9;
  uint64_t sum=0; for(int i=0;i<threads;i++) sum+=jobs[i].checked;
  printf("{\"existing\":%d,\"found\":%d,\"checked\":%llu,\"sec\":%.3f,\"perSec\":%.0f}\n",
    existing, total_found-existing, (unsigned long long)sum, sec, sum/(sec>0?sec:1));
  fclose(out); return 0;
}
