// SPDX-License-Identifier: MPL-2.0

module arrays_tb;
  timeunit 1ns;
  timeprecision 1ns;
  typedef struct packed { logic [7:0] tag; bit valid; } payload_t;
  class sample;
    bit marker;
    int fixed_words [2];
    int dynamic_words [];
    string string_queue [$];
    int sparse_words [string];
    payload_t payload;
  endclass
  sample obj;
  bit heartbeat;
  initial begin
    obj = new;
    obj.marker = 1;
    obj.fixed_words = '{1,2};
    obj.dynamic_words = new[2];
    obj.dynamic_words[0] = 3;
    obj.dynamic_words[1] = 4;
    obj.string_queue.push_back("first");
    obj.sparse_words["first"] = 5;
    obj.payload = '{8'h3e,1};
    #3;
    obj.fixed_words[1] = 6;
    obj.dynamic_words = new[3](obj.dynamic_words);
    obj.dynamic_words[2] = 7;
    obj.string_queue.push_front("second");
    obj.sparse_words.delete("first");
    obj.sparse_words["second"] = 8;
    obj.payload = '{8'h20,0};
    heartbeat = 1;
    #3 $finish;
  end
endmodule
