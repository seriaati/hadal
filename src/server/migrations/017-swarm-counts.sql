-- The answers given in swarms to built-in prompts that normal play asks too, kept apart from
-- `answer_counts`: a player listing all they can think of measures what players know, not what
-- they say first, so these never set a tier. They show the review which answers a list misses.
-- The columns mean what they mean in `answer_counts`.
create table swarm_counts (
  prompt text not null,
  answer text not null,
  typed text not null,
  judged text,
  times int not null default 1,
  primary key (prompt, answer)
);
select add_timestamps('swarm_counts');
